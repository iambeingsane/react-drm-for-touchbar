/**
 * Explicit bridge from the app layers to the react-drm renderer's Bar-off
 * support (Phase 5) — layers never reach into renderer internals. index.tsx
 * installs the implementation right after renderHot(); previews (which never
 * enter Bar off) simply have no API and the calls no-op.
 */
export interface RendererApi {
  /** false = Bar off: activity stops waking the bar, Touch Bar backlight to
   *  its lowest non-zero level (never 0 — 0 dead-panels the touch surface);
   *  true = restore normal behavior and the active backlight level. */
  setActivityWake(enabled: boolean): void;
}

let current: RendererApi | null = null;

export function setRendererApi(next: RendererApi | null): void {
  current = next;
}

export function getRendererApi(): RendererApi | null {
  return current;
}
