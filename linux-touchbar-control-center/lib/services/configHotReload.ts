/**
 * Hot reload of the layout-shaped parts of config.ts — the piece Apply needs a
 * restart for, removed.
 *
 * The bar reads config.ts once at startup (`configLoader` requires it and the
 * module caches), so every config edit until now needed `systemctl restart
 * react-drm`. This watcher re-reads the file when it changes and re-applies
 * what can safely change at runtime: BAR_LAYOUT and LEFT_LAYOUT, through the
 * same layoutStore path the "Live on Touch Bar" socket uses, so every panel
 * re-renders in place.
 *
 * Deliberately NOT applied live, with the reason logged when they change:
 *   - SLEEP, DISPLAY, ESC_KEY, LAYER_TRANSITION, … are read once at startup and
 *     feed native/monitor-level setup (sleep callbacks, the display context,
 *     the key reader). Half-applying those would leave the bar in a state
 *     neither the old nor the new config describes — a restart is the honest
 *     answer.
 *   - DOCK apps are consumed outside the layout store, so they are reported as
 *     needing a restart too rather than half-working.
 *
 * Interaction with the live socket: liveLayout reverts to a *saved* baseline
 * when its editor disconnects. That baseline is the startup snapshot here, so
 * a config change while an editor holds the lease would otherwise be reverted
 * to the stale one. Every applied update therefore also refreshes the saved
 * baseline (applyConfigLayout), keeping "reset" == "the config on disk".
 *
 * Watching the directory rather than the file: Apply's writeConfig rewrites the
 * file in place, but editors commonly write temp+rename, and a watch on the
 * file itself goes deaf after a rename. The directory watch survives both.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from 'react-drm';
import { layoutFromConfig, type BarLayout } from '@/lib/utils/layoutModel';
import { applyConfigLayout, getLayout } from '@/lib/utils/layoutStore';

const log = createLogger('config-hot-reload');

/** Config sections this watcher can apply without a restart. */
const LIVE_KEYS = new Set(['BAR_LAYOUT', 'LEFT_LAYOUT']);

export interface ConfigDiff {
  /** BAR_LAYOUT / LEFT_LAYOUT changed — applied to the live layout. */
  layoutChanged: boolean;
  /** Every other key that changed — needs a restart, reported verbatim. */
  otherChanged: string[];
}

/** Pure key-level diff between two config snapshots (JSON equality per key). */
export function diffConfigKeys(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): ConfigDiff {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  const otherChanged: string[] = [];
  let layoutChanged = false;
  for (const k of keys) {
    if (JSON.stringify(prev[k]) === JSON.stringify(next[k])) continue;
    if (LIVE_KEYS.has(k)) layoutChanged = true;
    else otherChanged.push(k);
  }
  return { layoutChanged, otherChanged };
}

/** The validated layout subset of a freshly loaded config. */
function freshLayout(config: Record<string, unknown>): BarLayout {
  return layoutFromConfig(config.BAR_LAYOUT, config.LEFT_LAYOUT);
}

export interface HotReloadEvent extends ConfigDiff {
  /** Whether a layout change was actually pushed to the store. */
  applied: boolean;
  /** Keys that changed with no effect until the next restart. */
  restartNeeded: string[];
}

export interface ConfigHotReload {
  stop(): void;
}

export function startConfigHotReload(opts: {
  /** Defaults to the config file the bar actually loaded. */
  configPath?: string;
  /** Defaults to cache-busting require — the same module configLoader uses. */
  load?: (configPath: string) => Record<string, unknown>;
  debounceMs?: number;
  onChange?: (info: HotReloadEvent) => void;
} = {}): ConfigHotReload {
  const configPath = opts.configPath ?? require.resolve('../../config');
  const load = opts.load ?? ((p: string) => {
    delete require.cache[p];
    return require(p) as Record<string, unknown>;
  });
  const debounceMs = opts.debounceMs ?? 250;

  let baseline: Record<string, unknown>;
  try {
    baseline = { ...load(configPath) };
  } catch (e) {
    log.warn(`cannot load ${configPath} — watcher idle:`, e instanceof Error ? e.message : e);
    return { stop() { /* nothing was started */ } };
  }

  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  const reload = () => {
    timer = null;
    if (stopped) return;
    let next: Record<string, unknown>;
    try {
      next = { ...load(configPath) };
    } catch (e) {
      // Deleted mid-write or syntactically broken: keep running on the last
      // good config and wait — the next good write re-syncs us.
      log.warn(`config.ts failed to load, keeping the current bar — ${e instanceof Error ? e.message : e}`);
      return;
    }

    const diff = diffConfigKeys(baseline, next);
    baseline = next;

    let applied = false;
    if (diff.layoutChanged) {
      const candidate = freshLayout(next);
      // Skip no-op rewrites (e.g. a comment-only edit inside BAR_LAYOUT): a
      // setLayout with identical data still re-renders every panel.
      if (JSON.stringify(candidate) !== JSON.stringify(getLayout())) {
        applyConfigLayout(candidate);
        applied = true;
        log.info(`config.ts changed — layout applied live (${JSON.stringify(candidate.rightButtons)})`);
      }
    }
    if (diff.otherChanged.length > 0) {
      log.warn(`config.ts changed, but these need a restart to take effect: ${diff.otherChanged.join(', ')}`);
    }
    opts.onChange?.({ ...diff, applied, restartNeeded: diff.otherChanged });
  };

  const watcher = fs.watch(path.dirname(configPath), (_event, filename) => {
    if (stopped || filename !== path.basename(configPath)) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(reload, debounceMs);
  });
  watcher.unref(); // a file watch must never be the thing keeping the bar alive

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      watcher.close();
    },
  };
}
