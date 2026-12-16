import React, { useEffect, useMemo, useRef, useState } from 'react';
import { animated, Box, Button, KEY, springTo, Svg, Text, useSpring, useSpringValue } from 'react-drm';
import { useAtom, useSetAtom } from 'jotai';
import { LuActivity, LuCamera, LuChevronLeft, LuDock, LuEye, LuEyeOff, LuGamepad2, LuGrid2X2, LuSun, LuVolume2, LuX } from 'react-icons/lu';
import { MdVolumeUp, MdBrightness4, MdBrightness7, MdVolumeDown, MdMicOff, MdSearch, MdSkipPrevious, MdPlayArrow, MdSkipNext, MdVolumeOff } from 'react-icons/md';
import { GlassButton, GlassButtonGroup, GlassSurface } from '@/components/GlassButton';
import { glassSpring, saturate } from '@/components/glassMotion';
import { launch } from '@/lib/services/launch';
import { useActiveWindow } from '@/lib/hooks/useActiveWindow';
import { useMediaPlayers } from '@/lib/hooks/useMediaPlayers';
import { mediaMprisListPinnedAtom } from '@/store/mediaMprisList';
import { insomniaCrashSeenAtom } from '@/store/insomnia';
import { useInsomniaStatus, formatCountdown } from '@/lib/hooks/useInsomnia';
import { useVolumeControl, readVolume, clampVolume } from '@/lib/hooks/useVolume';
import { useDisplayBrightnessControl, readBrightness, DISPLAY_DEVICE, TRACK_W as BRIGHTNESS_TRACK_W, clamp01 } from '@/lib/hooks/useBrightness';
import { audioTrackAnchorAtom, ANCHOR_TRACK_W } from '@/store/audioTrackAnchor';
import type { LayerConfig, LayoutChildren } from '@/lib/routes/loadRoutes';
import { DEFAULT_CHILD_NAME } from '@/lib/routes/loadRoutes';
import { go, routerAt } from '@/lib/routes/router-registry';
import { CUSTOM_LAYER } from '@/lib/utils/configLoader';
import { useLayout } from '@/lib/utils/layoutStore';
import { resolveOrder, type BarLayout } from '@/lib/utils/layoutModel';
import { isLeftPanel } from '@/lib/utils/layoutSchema';
import { leftPanelForClass } from '@/lib/utils/leftPanelRouting';
import { SELECTED_THEME } from '@/lib/theme';
import { keys } from '@/lib/services/keyInjector';
import path from 'path';

// How splitted itself transitions within the root layer host.
export const layerConfig: LayerConfig = {
  leaving:  { outAnim: 'fade' },
  entering: { inAnim:  'fade' },
};

// Its own children's default (app/splitted/page.tsx, named DEFAULT_CHILD_NAME)
// picks itself automatically — no layoutConfig needed here anymore.

type SplittedLeftLayerName = typeof DEFAULT_CHILD_NAME | 'browser' | 'konsole' | 'vlc' | 'dolphin' | 'vscode' | 'gwenview' | 'mediaMprisList';

// Which left panel a focused window gets: lib/utils/leftPanelRouting.ts (pure,
// shared with the sandbox's app-preview list).
function resolveLeftSideLayerByClass(activeClass: string): SplittedLeftLayerName {
  return leftPanelForClass(activeClass);
}

// Camera button: the first screenshot UI available — niri's built-in one,
// then KDE Spectacle, GNOME Screenshot, then grim + slurp (wlroots/Hyprland).
const SCREENSHOT_CMD = [
  'sock=$(ls "$XDG_RUNTIME_DIR"/niri.*.sock 2>/dev/null | head -1)',
  'if [ -n "$sock" ] && command -v niri >/dev/null; then NIRI_SOCKET="$sock" exec niri msg action screenshot; fi',
  'if command -v spectacle >/dev/null; then exec spectacle -r; fi',
  'if command -v gnome-screenshot >/dev/null; then exec gnome-screenshot -i; fi',
  'if command -v grim >/dev/null && command -v slurp >/dev/null; then',
  '  mkdir -p "$HOME/Pictures/Screenshots"',
  '  exec grim -g "$(slurp)" "$HOME/Pictures/Screenshots/screenshot-$(date +%Y%m%d-%H%M%S).png"',
  'fi',
].join('\n');

// ── Media control ─────────────────────────────────────────────────────────────

const ICON_SIZE = 30;
const iconStyle = { width: ICON_SIZE, height: ICON_SIZE };
const keyInk = '#edf4ff';

// app/splitted/layout.tsx sits two levels under its own root in both trees
// (linux-touchbar-control-center/app/splitted in dev, dist/app/splitted once
// built, with assets/ copied alongside dist/ at build time) — same relative
// depth either way, so one formula covers both instead of a dev/built branch.
const KBD_ILLUM_DOWN_ICON = path.join(__dirname, '..', '..', 'assets', 'kbd_illum_down.svg');
const KBD_ILLUM_UP_ICON   = path.join(__dirname, '..', '..', 'assets', 'kbd_illum_up.svg');

function MediaToolBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return <GlassButton style={{ flex: 1 }} onClick={onClick}>{children}</GlassButton>;
}

function MediaToolPanel({ iconSize }: { iconSize: number }) {
  const icon = (node: React.ReactNode) => <Box style={{ width: iconSize, height: iconSize, alignItems: 'center', justifyContent: 'center' }}>{node}</Box>;
  return (
    <Box style={{ flex: 1, gap: 20 }}>
      <GlassButtonGroup style={{ flexGrow: 2, gap: 2 }}>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.BRIGHTNESSDOWN)}>{icon(<MdBrightness4 style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.BRIGHTNESSUP)}>{icon(<MdBrightness7 style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
      </GlassButtonGroup>
      <Box style={{ flexGrow: 1 }}>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.MICMUTE)}>{icon(<MdMicOff style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
      </Box>
      <Box style={{ flexGrow: 1 }}>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.SEARCH)}>{icon(<MdSearch style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
      </Box>
      <GlassButtonGroup style={{ flexGrow: 2, gap: 2 }}>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.KBDILLUMDOWN)}>{icon(<Svg src={KBD_ILLUM_DOWN_ICON} width={iconSize} height={iconSize} />)}</MediaToolBtn>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.KBDILLUMUP)}>{icon(<Svg src={KBD_ILLUM_UP_ICON} width={iconSize} height={iconSize} />)}</MediaToolBtn>
      </GlassButtonGroup>
      <GlassButtonGroup style={{ flexGrow: 3, gap: 2 }}>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.PREVIOUSSONG)}>{icon(<MdSkipPrevious style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.PLAYPAUSE)}>{icon(<MdPlayArrow style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.NEXTSONG)}>{icon(<MdSkipNext style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
      </GlassButtonGroup>
      <GlassButtonGroup style={{ flexGrow: 3, gap: 2 }}>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.MUTE)}>{icon(<MdVolumeOff style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.VOLUMEDOWN)}>{icon(<MdVolumeDown style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
        <MediaToolBtn onClick={() => keys.pressKey(KEY.VOLUMEUP)}>{icon(<MdVolumeUp style={{ width: iconSize, height: iconSize }} fill={keyInk} stroke="none" />)}</MediaToolBtn>
      </GlassButtonGroup>
      
    </Box>
  );
}

// The menu grows from the actual chevron, even after a live layout reorder.
// The leading edge reaches out ahead of the body. Closing uses one spring
// for every axis, so the glass returns to the key as a single shape.
const menuSprings = {
  reach: glassSpring(2 * Math.PI / 0.43, 0.53),
  size: glassSpring(2 * Math.PI / 0.33, 1),
  across: glassSpring(2 * Math.PI / 0.54, 0.72),
  content: glassSpring(2 * Math.PI / 0.94, 0.82),
};
const closeSpring = glassSpring(2 * Math.PI / 0.56, 0.9);
type MenuPhase = 'home' | 'opening' | 'open' | 'closing';

function useMediaMenu(width: number, height: number, anchor: number, phase: MenuPhase, setPhase: (phase: MenuPhase) => void) {
  const expanded = phase === 'opening' || phase === 'open';
  const target = Number(expanded);
  const { entrance } = useSpring({ from: { entrance: 0 }, entrance: 1, config: { duration: 160 } });
  const { reach, size, across, content } = useSpring({
    reach: target, size: target, across: target, content: target,
    config: key => expanded ? menuSprings[key as keyof typeof menuSprings] : closeSpring,
    onChange: ({ value }) => {
      if (phase === 'opening' && value.content >= 0.7) setPhase('open');
      if (phase === 'closing' && value.content < 0.01) setPhase('home');
    },
  });
  const left = springTo([reach, size], (edge, body) =>
    Math.round(anchor * (1 - body) + Math.min(anchor, 80) * (body - edge)));
  const inset = across.to(t => Math.round(7 * (1 - t)));
  const reveal = content.to(t => saturate((t - 0.3) / 0.4));
  return {
    homeOpacity: springTo([entrance, content], (alpha, t) => alpha * (1 - saturate(t / 0.3))),
    surfaceOpacity: springTo([content, reveal], (t, visible) => saturate(t / 0.12) * (1 - visible)),
    clip: {
      left, top: inset, height: inset.to(y => height - 2 * y),
      width: size.to(t => Math.round(56 + (width - 56) * t)),
    },
    // Counter the clip's motion so every key stays anchored at its final x.
    controls: { left: left.to(x => -x), top: inset.to(y => -y), opacity: reveal },
  };
}

interface RightBtn {
  key: string;
  icon: React.ReactElement;
  width: number;
  tint?: string;
  selected?: boolean;
  onClick: () => void;
  onLongPress?: () => void;
  onTouchStart?: (x: number, y: number) => void;
  onTouchMove?: (x: number, y: number) => void;
  onTouchEnd?: (x: number, y: number) => void;
}

/** The eye button's content: closed eye while idle, open eye + countdown
 *  during a session, and a red eye-off after the daemon crashed with a session
 *  up (VERIFY-CLAUDE-PHASE-4's design note) until the next tap opens the layer.
 *  Polls status every 5 s while visible; the countdown ticks locally between
 *  polls. */
function EyeBtnContent() {
  const status = useInsomniaStatus();
  const [now, setNow] = useState(() => Date.now());
  const [crashAcked] = useAtom(insomniaCrashSeenAtom);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  if (status?.state === 'active') {
    const countdown = formatCountdown(status.endsAt, now) ?? '∞';
    return (
      <Box style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }}>
        <LuEye style={{ width: 20, height: 20 }} stroke="#8fd4ff" />
        <Text color="#60a5fa" fontSize={14} fontFamily="IosevkaTerm Nerd Font">{countdown}</Text>
      </Box>
    );
  }
  const lastEnded = status?.lastEnded;
  const unseenCrash = lastEnded?.reason === 'crashed' && lastEnded.at > crashAcked;
  return <LuEyeOff style={iconStyle} stroke={unseenCrash ? SELECTED_THEME.error : keyInk} />;
}

const BASE_BTNS: Omit<RightBtn, 'onClick'>[] = [
  { key: 'back',       width: 56,  icon: <LuChevronLeft style={iconStyle} stroke={keyInk} /> },
  { key: 'volume',     width: 120, icon: <LuVolume2 style={iconStyle} stroke="#c1e4ff" />, tint: '#50aaff' },
  { key: 'brightness', width: 120, icon: <LuSun style={iconStyle} stroke="#ffe398" />, tint: '#ffb84d' },
  { key: 'linux',      width: 120, icon: <LuActivity style={iconStyle} stroke="#a9f2fa" />, tint: '#51cddd' },
  { key: 'playpause',  width: 120, icon: <LuDock style={iconStyle} stroke="#e0d7ff" />, tint: '#ac8afa' },
  { key: 'screenshot', width: 120, icon: <LuCamera style={iconStyle} stroke="#ffd172" />, tint: '#ffa94f' },
  { key: 'snake',      width: 120, icon: <LuGamepad2 style={iconStyle} stroke="#89f8bf" />, tint: '#45dc9a' },
  { key: 'eye',        width: 118, icon: <EyeBtnContent /> },
];

const EQ_BAR_W = 4;
const EQ_BARS = [
  { h: 12, dur: 540, delay: 0   },
  { h: 24, dur: 700, delay: 120 },
  { h: 18, dur: 600, delay: 60  },
  { h: 28, dur: 480, delay: 180 },
];

function EqBar({ h, dur, delay, playing }: { h: number; dur: number; delay: number; playing: boolean }) {
  const op = useSpringValue(1);
  useEffect(() => {
    if (playing) {
      op.start({ to: 0.3, loop: { reverse: true }, config: { duration: dur }, delay });
    } else {
      op.stop();
      op.start({ to: 1, config: { duration: 200 } });
    }
    return () => { op.stop(); };
  }, [playing, op, dur, delay]);

  return <animated.Box style={{ width: EQ_BAR_W, height: h, opacity: op, backgroundColor: keyInk, borderRadius: 2 }} />;
}

function EqualizerIcon({ playing }: { playing: boolean }) {
  return (
    <Box style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: 3, height: ICON_SIZE }}>
      {EQ_BARS.map((b, i) => <EqBar key={i} {...b} playing={playing} />)}
    </Box>
  );
}

// ── Config-driven order (BAR_LAYOUT) ─────────────────────────────────────────

/** Resolves the right-hand cluster order from the live layout (seeded from
 *  config BAR_LAYOUT.rightButtons; see layoutStore.ts): ids are matched against
 *  BASE_BTNS keys (unknown ids dropped) and any id missing from the list is
 *  appended in its built-in position, so a partial config never loses buttons.
 *  Empty/missing list → built-in order (REL-03: old configs without BAR_LAYOUT
 *  keep working unchanged). Keys listed in BAR_LAYOUT.hidden are left out. */
function resolveRightButtons(layout: BarLayout): Omit<RightBtn, 'onClick'>[] {
  const byKey = new Map(BASE_BTNS.map(b => [b.key, b]));
  return resolveOrder(layout.rightButtons, BASE_BTNS.map(b => b.key), new Set(layout.hidden))
    .map(key => ({ ...byKey.get(key)! }));
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function SplittedLayout({ width, height, children, path }: {
  width:    number;
  height:   number;
  children: LayoutChildren; // renders app/splitted/*/page.tsx's active child
  path:     string;         // 'splitted' — for addressing its own children
}) {
  const { class: activeClass } = useActiveWindow();
  const layout = useLayout();
  const { show: showMedia, loading: mediaLoading, players } = useMediaPlayers();
  const [isMediaMprisListPinned, setIsMediaMprisListPinned] = useAtom(mediaMprisListPinnedAtom);
  const [, setCrashAcked] = useAtom(insomniaCrashSeenAtom);
  const mediaPlaying = useMemo(() => players.some(p => p.state.status === 'Playing'), [players]);
  const { setVolume, syncVolume } = useVolumeControl();
  const { setBrightness } = useDisplayBrightnessControl();
  const setAudioTrackAnchor = useSetAtom(audioTrackAnchorAtom);
  // Long-press-and-drag on the volume/brightness buttons: the touch never
  // leaves the button's registered gesture (layer swaps don't retarget an
  // in-progress touch), so the whole hold-then-slide-left/right gesture is
  // driven from here even after the corresponding slider layer is on screen.
  const volDragRef = useRef<{ x: number; v: number } | null>(null);
  const volTouchXRef = useRef(0);
  const brightDragRef = useRef<{ x: number; v: number } | null>(null);
  const brightTouchXRef = useRef(0);
  const [mediaPhase, setMediaPhase] = useState<MenuPhase>('home');
  const mediaBtns: RightBtn[] = useMemo(() => {
    // Dispatch each button's action by its key, not its position, so reordering
    // BASE_BTNS can't silently wire a button to the wrong action.
    const actions: Record<string, () => void> = {
      back:       () => setMediaPhase('opening'),
      linux:      () => go('systembar', 'slide-up'),
      volume:     () => { setAudioTrackAnchor(null); go('audio-slider', 'fade'); },
      brightness: () => go('brightness-slider', 'fade'),
      playpause:  () => go('dock', 'slide-up'),
      // Interactive screenshot with whatever the desktop provides (launch()
      // runs it inside the user's session, with its XDG_RUNTIME_DIR).
      screenshot: () => launch('sh', ['-c', SCREENSHOT_CMD]),
      snake:      () => go('games', 'slide-left'), // gamepad opens the games menu (Snake/Dino/Piano/Pong)
      eye:        () => { setCrashAcked(Date.now()); go('insomnia', 'fade'); }, // tapping the eye acknowledges the crashed-session indication
    };
    // Config-driven order (BAR_LAYOUT): resolve ids → BASE_BTNS entries, wire actions.
    const base: RightBtn[] = resolveRightButtons(layout).map(b => ({ ...b, onClick: actions[b.key] ?? (() => {}) }));
    const volumeBtn = base.find(b => b.key === 'volume');
    if (volumeBtn) {
      // Enters the anchored live-drag: reads the current volume, anchors the
      // track to the touch point, and switches to audio-slider near-instantly
      // (a live drag can't wait out a leisurely fade — every touchmove that
      // lands during a slow transition updates volume on a layer that isn't
      // visible yet, so the drag's start goes unseen). Called from onLongPress
      // (finger held still) and, faster, from onTouchMove the moment real drag
      // intent is detected — whichever happens first.
      const enterVolumeDrag = (touchX: number) => {
        const startVol = readVolume();
        volDragRef.current = { x: touchX, v: startVol };
        // The shared volume atom only refreshes on live pactl events while
        // AudioSliderLayer is mounted — if volume changed externally while
        // it wasn't (e.g. a hardware key), the atom can be stale here. Sync
        // it to the freshly-read value so SliderTrack's fill (which drives
        // where the knob actually renders) agrees with the anchor math below
        // — otherwise the knob lands wherever the stale fill puts it, not on
        // the touch point.
        syncVolume(startVol);
        // Anchor the track so its knob (at fill*ANCHOR_TRACK_W along the
        // track) lands exactly on the touch point: trackLeft = touchX -
        // vol*ANCHOR_TRACK_W. Set once — stays correct for the whole drag
        // since the knob's own fill-driven position already absorbs the
        // finger's movement. Sensitivity here must match ANCHOR_TRACK_W (not
        // the default TRACK_W) since that's the width the anchored track
        // actually renders at.
        // 5.5 is half of the inset safe x of pixel shifting
        setAudioTrackAnchor({ x: touchX -( startVol * ANCHOR_TRACK_W )-5.5});
        go('audio-slider', {
          fromLayerSwitch: { outAnim: 'fade', duration: 5 },
          toLayerSwitch:   { inAnim: 'fade', duration: 500, showAfter: 0 },
        });
      };

      volumeBtn.onTouchStart = (x) => { volTouchXRef.current = x; };
      volumeBtn.onLongPress = () => {
        if (volDragRef.current) return; // already entered via an early drag-move
        enterVolumeDrag(volTouchXRef.current);
      };
      volumeBtn.onTouchMove = (x) => {
        if (!volDragRef.current) {
          // Finger started moving before the long-press timer fired — real
          // drag intent doesn't wait; enter as soon as it's past tap jitter.
          if (Math.abs(x - volTouchXRef.current) < 8) return;
          enterVolumeDrag(volTouchXRef.current);
        }
        const nv = clampVolume(volDragRef.current!.v + (x - volDragRef.current!.x) / ANCHOR_TRACK_W);
        setVolume(nv);
        volDragRef.current = { x, v: nv };
      };
      volumeBtn.onTouchEnd = () => { volDragRef.current = null; setAudioTrackAnchor(null); };
    }
    const brightnessBtn = base.find(b => b.key === 'brightness');
    if (brightnessBtn) {
      // See enterVolumeDrag above — same reasoning: a live drag can't wait out
      // a leisurely transition, so switch fast and let onTouchMove trigger
      // this itself the moment real drag intent is detected, not just onLongPress.
      const enterBrightnessDrag = (touchX: number) => {
        brightDragRef.current = { x: touchX, v: readBrightness(DISPLAY_DEVICE) };
        go('brightness-slider', {
          fromLayerSwitch: { outAnim: 'slide-up', duration: 100 },
          toLayerSwitch:   { inAnim: 'slide-up', duration: 100, showAfter: 0 },
        });
      };

      brightnessBtn.onTouchStart = (x) => { brightTouchXRef.current = x; };
      brightnessBtn.onLongPress = () => {
        if (brightDragRef.current) return; // already entered via an early drag-move
        enterBrightnessDrag(brightTouchXRef.current);
      };
      brightnessBtn.onTouchMove = (x) => {
        if (!brightDragRef.current) {
          if (Math.abs(x - brightTouchXRef.current) < 8) return; // still just tap jitter
          enterBrightnessDrag(brightTouchXRef.current);
        }
        const nv = clamp01(brightDragRef.current!.v + (x - brightDragRef.current!.x) / BRIGHTNESS_TRACK_W);
        setBrightness(nv);
        brightDragRef.current = { x, v: nv };
      };
      brightnessBtn.onTouchEnd = () => { brightDragRef.current = null; };
    }
    if (showMedia) {
      base.splice(1, 0, {
        key: 'media',
        icon: <EqualizerIcon playing={mediaPlaying && mediaPhase === 'home'} />,
        width: 120,
        tint: SELECTED_THEME.primary,
        selected: isMediaMprisListPinned,
        // Just toggle the pin — the navigation effect below reacts to the
        // change and drives the left panel (no manual go() here, which would
        // fire the fade twice).
        onClick: () => setIsMediaMprisListPinned(p => !p),
      });
    }
    if (CUSTOM_LAYER.showButton) {
      base.push({
        key: 'customlayer',
        icon: <LuGrid2X2 style={iconStyle} stroke={keyInk} />,
        width: 50,
        onClick: () => go('custom-layer', 'slide-up'),
      });
    }

    return base;
  }, [showMedia, isMediaMprisListPinned, activeClass, mediaPlaying, mediaPhase, layout]);

  const gap = 2;
  const rightW = mediaBtns.reduce((sum, b) => sum + b.width, 0) + Math.max(0, mediaBtns.length - 1) * gap;
  const leftW = Math.max(0, width - rightW - 20);
  const beforeChevron = mediaBtns.slice(0, Math.max(0, mediaBtns.findIndex(btn => btn.key === 'back')));
  const anchor = width - rightW + beforeChevron.reduce((x, btn) => x + btn.width + gap, 0);
  const menu = useMediaMenu(width, height, anchor, mediaPhase, setMediaPhase);

  const leftTargetRef = useRef<SplittedLeftLayerName | null>(null);
  useEffect(() => {
    // A sandbox editor can pin a panel (so it can arrange e.g. the vscode
    // buttons while a browser has focus); otherwise the media list when pinned,
    // otherwise resolve from the active window. Never set on the real bar.
    const target: SplittedLeftLayerName = isLeftPanel(layout.pinnedLeft)
      ? layout.pinnedLeft
      : isMediaMprisListPinned
        ? 'mediaMprisList'
        : resolveLeftSideLayerByClass(activeClass);

    // A nested host can re-register after this effect during a panel change.
    if (target === leftTargetRef.current) {
      const t = setTimeout(() => {
        const current = routerAt(path)?.current;
        if (current && current !== target) go(`${path}/${target}`, 'fade');
      }, 0);
      return () => clearTimeout(t);
    }
    leftTargetRef.current = target;
    // go() queues this until the target actually mounts if it hasn't yet
    // (e.g. this very first run, before splitted's own nested host has
    // registered itself) — no need to wait for it here ourselves.
    go(`${path}/${target}`, 'fade');
  }, [activeClass, isMediaMprisListPinned, path, layout.pinnedLeft]);

  useEffect(() => {
    if (mediaLoading) return;
    if (showMedia) return;
    if (!isMediaMprisListPinned) return;
    setIsMediaMprisListPinned(false);
  }, [showMedia, mediaLoading, isMediaMprisListPinned]);

  return (
    <Box style={{ flex: 1, overflow: 'hidden' }}>
      {/* Keep the active application mounted while the media tray is in use. */}
      <animated.Box style={{ flex: 1, left: mediaPhase === 'open' ? -width : 0, opacity: menu.homeOpacity }}>
        <Box style={{ width: leftW, overflow: 'hidden' }}>{children(leftW, height)}</Box>
        <Box style={{ position: 'absolute', right: 0, top: 0, width: rightW, height, gap }}>
          {mediaBtns.map(btn => (
            <GlassButton
              key={btn.key}
              id={btn.key}
              width={btn.width}
              tint={btn.tint}
              selected={btn.selected}
              onClick={btn.onClick}
              onLongPress={btn.onLongPress}
              onTouchStart={btn.onTouchStart}
              onTouchMove={btn.onTouchMove}
              onTouchEnd={btn.onTouchEnd}
            >
              {btn.icon}
            </GlassButton>
          ))}
        </Box>
      </animated.Box>
      {mediaPhase !== 'home' && <>
        {/* The registry hit-tests layout boxes even when clipped or transparent.
            Block the home keys and the gaps between groups during expansion. */}
        <Button color="transparent" activeColor="transparent" style={{ position: 'absolute', width, height }} />
        <animated.Box style={{ position: 'absolute', borderRadius: 27, overflow: 'hidden', ...menu.clip }}>
          <animated.Box style={{ position: 'absolute', width: '100%', height: '100%', opacity: menu.surfaceOpacity }}>
            <GlassSurface />
          </animated.Box>
          <animated.Box style={{ position: 'absolute', width, height, gap, ...menu.controls }}>
            <GlassButton width={60} style={{ marginRight: 16 }} onClick={() => setMediaPhase('closing')}>
              <LuX style={iconStyle} stroke={keyInk} />
            </GlassButton>
            <MediaToolPanel iconSize={32} />
          </animated.Box>
        </animated.Box>
        {mediaPhase !== 'open' && (
          <Button color="transparent" activeColor="transparent" style={{ position: 'absolute', width, height }} />
        )}
      </>}
    </Box>
  );
}
