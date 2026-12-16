import fs from 'fs';
import path from 'path';
import { KeyboardReader, PreviewDisplay, createDisplay, renderHot, resolveKeyCode, startPreviewServer, TB_BACKLIGHT_NAMES, DISPLAY_BACKLIGHT_NAMES, TOUCHBAR_DRM_DRIVERS, TOUCHBAR_USB_VENDOR_ID, TOUCHBAR_USB_PRODUCT_ID, TOUCHBAR_USB_BRIDGE } from 'react-drm';
import { DISPLAY, SCREENSHOT, SLEEP, ESC_KEY } from './lib/utils/configLoader';
import { attachTouchBar, ensureTouchBarAttached, watchSleep } from '@/lib/services/suspend';
import { startStallWatchdog, type StallWatchdog } from '@/lib/services/stallWatchdog';
import { setRendererApi } from '@/lib/services/rendererApi';
import { createLogger } from 'react-drm';
import { startCustomLayer } from '@/lib/customLayer';
import { getLayout, setLayout } from '@/lib/utils/layoutStore';
import { parseLayoutPatch } from '@/lib/utils/layoutModel';
import { RIGHT_BUILT_IN, LEFT_BUILT_IN, LEFT_PANELS } from '@/lib/utils/layoutSchema';
import { APP_PREVIEWS, leftPanelForClass } from '@/lib/utils/leftPanelRouting';
import { setActiveWindowOverride, getActiveWindowState } from '@/lib/activeWindow/store';
import { getActionsState, setRealActions } from '@/lib/services/sandboxActions';
import { BAR_SCREENS, isBarScreen } from '@/lib/utils/screens';
import { startLiveLayout } from '@/lib/services/liveLayout';
import { startConfigHotReload } from '@/lib/services/configHotReload';
import { go, routerAt } from '@/lib/routes/router-registry';
import { stopSessionBusBridge } from '@/lib/utils/sessionBusBridge';
import { startDockWatcher } from '@/lib/services/dockStore';
import { getDemoScrubIndex, setDemoScrubIndex } from '@/lib/dock/demoStore';

const log = createLogger('react-drm');

// Show what the resolved .env hardware profile produced. Import-block order
// matters: react-drm loads the repo .env first (src/native/env.ts), so these
// values are the seeded ones, not just the compiled defaults.
log.info('hardware profile:',
  JSON.stringify({
    TB_BACKLIGHT_NAMES,
    DISPLAY_BACKLIGHT_NAMES,
    TOUCHBAR_DRM_DRIVERS,
    USB: `${TOUCHBAR_USB_VENDOR_ID}:${TOUCHBAR_USB_PRODUCT_ID}`,
    TOUCHBAR_USB_BRIDGE,
    BOOT_LOGO: process.env.REACT_DRM_BOOT_LOGO || '(unset)',
  }, null, 2));

// The app owns the Touch Bar lifecycle in every run mode — manual `npm run
// dev` and react-drm.service alike: attach at startup, quiesce before system
// sleep, re-attach + resume after. SLEEP.enabled in config.ts turns it off.
// None of this applies to the browser preview backend — there's no physical
// Touch Bar to attach/detach, and waiting on one would just stall startup.
const isPreview = process.env.REACT_DRM_BACKEND === 'preview';
// A sandbox is a preview instance an editor (touchbar-control) drives: its
// layout can be replaced live over POST /layout, and nothing may move or fade
// the picture — the editor crops widgets out of the streamed frame at their
// scene coordinates, so pixel shift and dim/off would misalign or blank them.
const isSandbox = isPreview && process.env.REACT_DRM_SANDBOX === '1';

// Stand-in when the watchdog is off; typed by the interface so it can never
// drift from the real one.
const NO_WATCHDOG: StallWatchdog = { pause: () => {}, resume: () => {}, stop: () => {} };

async function main() {
  if (SLEEP.enabled && !isPreview) {
    await ensureTouchBarAttached().catch(e => {
      log.warn('Touch Bar attach failed:', e instanceof Error ? e.message : e);
    });
  }

  const keyboard = new KeyboardReader();
  const display  = createDisplay(process.argv[2]);

  // Custom Layer prototype: owns its own widget list + config-gui bridge,
  // entirely separate from config.ts/config.blueprint.ts. Started
  // unconditionally (not preview-only) since config-gui needs a live target
  // to drag onto in normal operation, not just during dev preview.
  // Layer width accounts for the EscKey on wide Touch Bars (same logic as
  // app/layout.tsx's root layout).
  const showEsc = display.width >= ESC_KEY.minWidth && ESC_KEY.onLayers === 'all';
  const layerWidth = showEsc ? display.width - ESC_KEY.width - ESC_KEY.gap : display.width;
  const customLayer = startCustomLayer(layerWidth, display.height);
  // The physical bar accepts live layout edits from touchbar-control ("Live on
  // Touch Bar"); previews don't — the sandbox has its own /layout route.
  // `result` is created below; wake only runs on a later live edit.
  const liveLayout = isPreview ? null : startLiveLayout({
    snapshot: file => display.screenshot(file),
    wake: () => result.wake(),
  });
  // And config.ts edits apply live too — the layout subset of it, no restart.
  // Previews are excluded: the preview server already restarts the whole
  // instance on a config change, and racing that with an in-place apply would
  // be two writers to the same bar.
  if (!isPreview) {
    startConfigHotReload();
  }
  const stopDockWatcher = startDockWatcher();

  // Save what the touchbar currently shows as a PNG when all combo keys are
  // held. Fires once per press — re-arms only after a combo key is released.
  const screenshotCodes = SCREENSHOT.keys.map(resolveKeyCode);
  const heldCodes = new Set<number>();
  let screenshotArmed = true;
  keyboard.onKey((code, value) => {
    if (!screenshotCodes.includes(code)) return;
    if (value === 0) { heldCodes.delete(code); screenshotArmed = true; return; }
    heldCodes.add(code);
    if (!screenshotArmed || !screenshotCodes.every(c => heldCodes.has(c))) return;
    screenshotArmed = false;
    try {
      fs.mkdirSync(SCREENSHOT.dir, { recursive: true });
      const file = path.join(SCREENSHOT.dir, `touchbar-${new Date().toISOString().replace(/[:.]/g, '-')}.png`);
      display.screenshot(file);
      log.info(`screenshot saved: ${file}`);
    } catch (e) {
      log.error('screenshot failed:', e instanceof Error ? e.message : e);
    }
  });

  const result = renderHot(path.resolve(__dirname, 'App'), display, {
    dimSecs:          isSandbox ? 0 : DISPLAY.dimSecs,
    offSecs:          isSandbox ? 0 : DISPLAY.offSecs,
    pixelShiftSecs:   isSandbox ? 0 : DISPLAY.pixelShiftSecs,
    keyboardReader:   keyboard,
    appProps:         { keyboard },
    activeBrightness: DISPLAY.activeBrightness,
    flushFps:         DISPLAY.flushFps,
    partialFlush:     DISPLAY.partialFlush,
    touchEnabled:     !isPreview,
    backlightSink:    isPreview ? () => {} : undefined,
    //  adaptiveBrightness: true
  });

  // Phase 5: the eye button's Bar-off mode talks to the renderer through this
  // explicit bridge — layers never reach into renderer internals. Previews
  // never enter Bar off, so leaving the bridge unset there is fine.
  setRendererApi({ setActivityWake: enabled => result.setActivityWake(enabled) });

  // A blocked main thread cannot notice it is stuck: no timer, no SIGTERM
  // handler and no in-process guard runs while it is blocked. The watchdog
  // watches a heartbeat from a worker thread and SIGKILLs the process when it
  // goes stale, which react-drm.service's Restart=always turns back into a
  // working bar. REACT_DRM_STALL_MS=0 turns it off. Previews are excluded —
  // touchbar-control's dev server must never be killed by a watchdog.
  const stallMs = Number(process.env.REACT_DRM_STALL_MS ?? 15000);
  const watchdogOn = !isPreview && Number.isFinite(stallMs) && stallMs > 0;
  // A no-op stand-in keeps pause()/resume() unconditional below instead of
  // threading an optional through the sleep callbacks.
  const watchdog = watchdogOn ? startStallWatchdog({ stallMs }) : NO_WATCHDOG;
  if (watchdogOn) log.info(`stall watchdog: ${stallMs} ms`);

  if (SLEEP.enabled && !isPreview) {
    watchSleep({
      onSleep: () => {
        watchdog.pause();
        result.suspend();
      },
      onResume: async () => {
        await attachTouchBar();
        // KeyboardReader already auto-reconnects on device loss. Forcing a
        // fresh udev enumeration here races the BCE/T2 resume path and can
        // abort inside libudev before the input tree is stable again.
        result.resume();
        // Fresh heartbeat on the way back in, after the re-attach: the first
        // watchdog tick after a resume would otherwise measure the time spent
        // asleep and kill the bar.
        watchdog.resume();
      },
    }).catch(e => {
      log.warn('sleep watcher unavailable:', e instanceof Error ? e.message : e);
    });
  }

  if (isPreview) {
    // toSvg exposes the live scene as markup at GET /svg — same post-Yoga
    // layout the Cairo frames come from, with each `id`-tagged widget emitted
    // as <g data-id="…">. That's what the designer edits against.
    // Read-only scene endpoints are on for every preview; layout writes only in
    // a sandbox, so a plain preview can't be rearranged from outside.
    startPreviewServer(display as PreviewDisplay, result, {
      routes: {
        '/scene': { get: () => ({ width: display.width, height: display.height, boxes: result.sceneBoxes() }) },
        '/layout-schema': { get: () => ({
          right: RIGHT_BUILT_IN, left: LEFT_BUILT_IN, panels: LEFT_PANELS,
          apps: APP_PREVIEWS.map(a => ({ ...a, panel: leftPanelForClass(a.class) })),
        }) },
        '/layout': isSandbox
          ? { get: getLayout, post: body => setLayout(parseLayoutPatch(body)) }
          : { get: getLayout },
        // Sandbox only: pretend a window is focused ("Preview as app"), and
        // choose whether bar actions really run (keys, focus, launches).
        ...(isSandbox ? {
          '/active-window': {
            get: getActiveWindowState,
            post: (body: unknown) => {
              const b = body as { class?: unknown; title?: unknown } | null;
              if (b === null) { setActiveWindowOverride(null); return getActiveWindowState(); }
              if (typeof b?.class !== 'string' || b.class.length > 128) throw new Error('class must be a string');
              const title = typeof b.title === 'string' ? b.title.slice(0, 256) : '';
              setActiveWindowOverride({ class: b.class, title, pid: 0 });
              return getActiveWindowState();
            },
          },
          // Screen navigator: which top-level screen is showing; jump to one.
          '/screen': {
            get: () => ({ current: routerAt('')?.current ?? null, screens: BAR_SCREENS }),
            post: (body: unknown) => {
              const to = (body as { to?: unknown } | null)?.to;
              if (!isBarScreen(to)) throw new Error('unknown screen');
              go(to, 'fade');
              return { current: to, screens: BAR_SCREENS };
            },
          },
          '/actions': {
            get: getActionsState,
            post: (body: unknown) => {
              const real = (body as { real?: unknown } | null)?.real;
              if (typeof real !== 'boolean') throw new Error('real must be true or false');
              setRealActions(real);
              return getActionsState();
            },
          },
          '/demo': {
            get: () => ({ scrubIndex: getDemoScrubIndex() }),
            post: (body: unknown) => {
              const b = body as { scrubIndex?: unknown } | null;
              const idx = typeof b?.scrubIndex === 'number' ? b.scrubIndex : null;
              setDemoScrubIndex(idx);
              return { scrubIndex: idx };
            },
          },
        } : {}),
      },
      // Sandbox pages crop widgets out of frames; send each frame's own boxes
      // with it so the crops never read one layout's pixels at another's
      // positions (the cluster animates its width after every reorder).
      frameScene: isSandbox
        ? () => ({ width: display.width, height: display.height, boxes: result.sceneBoxes() })
        : undefined,
    }, () => result.toSvg());
  }

  let shuttingDown = false;
  function shutdown(signal = 'signal') {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`react-drm: shutting down (${signal})`);
    setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000).unref();
    try { stopSessionBusBridge(); } catch {}
    try { watchdog.stop(); } catch {}
    try { customLayer.stop(); } catch {}
    try { liveLayout?.stop(); } catch {}
    try { stopDockWatcher(); } catch {}
    setRendererApi(null); // Bar off never outlives the process
    try { result.unmount(); } catch {}
    // Re-raise TERM after the one-shot handler unregisters. This exits even
    // with blocked evdev readers and systemd records a clean manual stop.
    process.kill(process.pid, signal === 'SIGTERM' ? 'SIGTERM' : 'SIGKILL');
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  // When a game component sets stdin to raw mode, Ctrl+C is delivered as 0x03
  // instead of SIGINT. This handler catches it from any layer.
  if (process.stdin.isTTY) {
    process.stdin.on('data', (chunk: Buffer) => { if (chunk[0] === 3) shutdown('Ctrl+C'); });
  }
}

main().catch(e => {
  log.error('startup failed:', e instanceof Error ? e.message : e);
  process.exit(1);
});
