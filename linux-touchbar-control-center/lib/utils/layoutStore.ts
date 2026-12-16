/**
 * The live bar layout. Seeded from config (BAR_LAYOUT / LEFT_LAYOUT) at
 * startup; from there it changes only through the two runtime paths below — a
 * sandbox preview's POST /layout, the "Live on Touch Bar" socket's leased
 * edits, and configHotReload applying a changed config.ts — and every panel
 * re-renders in place. No restart for any of them.
 */
import { useSyncExternalStore } from 'react';
import { BAR_LAYOUT, LEFT_LAYOUT } from './configLoader';
import { layoutFromConfig, type BarLayout } from './layoutModel';

let current: BarLayout = layoutFromConfig(BAR_LAYOUT, LEFT_LAYOUT);
// What "reset" restores: the layout the config on disk describes. Starts as the
// startup snapshot; configHotReload keeps it fresh, so a config edit can never
// be reverted to the stale one by a live editor disconnecting.
let savedLayout: BarLayout = current;
const listeners = new Set<() => void>();

export function getLayout(): BarLayout {
  return current;
}

/** The layout config.ts currently describes — liveLayout's "reset" target. */
export function getSavedLayout(): BarLayout {
  return savedLayout;
}

/**
 * Installs a freshly-validated layout as both the live one and the saved
 * baseline. Like setLayout but for "the config changed" — which is not a
 * lease: it also updates what the bar falls back to.
 */
export function applyConfigLayout(next: BarLayout): BarLayout {
  savedLayout = next;
  return setLayout({ rightButtons: next.rightButtons, hidden: next.hidden, left: next.left });
}

/** Replaces the given fields (already validated — see parseLayoutPatch). */
export function setLayout(patch: Partial<BarLayout>): BarLayout {
  current = { ...current, ...patch };
  for (const l of listeners) l();
  return current;
}

export function subscribeLayout(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Re-renders the caller whenever the layout is replaced. */
export function useLayout(): BarLayout {
  return useSyncExternalStore(subscribeLayout, getLayout, getLayout);
}
