/**
 * The Bar-off activity gate (Phase 5): while the user has turned the bar off,
 * keyboard / pointer / lid-open activity must NOT wake it — only a tap that
 * lands on a registered target (the dim eye button) may. Pure decision logic,
 * the wake action is injected, so the gate is unit-testable without devices.
 */
export interface ActivityGate {
  /** False while Bar off is on. */
  isEnabled(): boolean;
  /** Key press, pointer move, lid open — ignored while disabled. */
  activity(): void;
  /** Touch-down at a point: allowed while enabled, and (so the eye can be
   *  tapped to exit) when `hasHit` says the touch landed on a real target. */
  touchStart(x: number, y: number, hasHit: boolean): void;
  /** Touch drags on the black screen never wake Bar off. */
  touchMove(): void;
  touchEnd(): void;
  /** Exit Bar off: re-enables and wakes once (restores the active backlight
   *  level via the wake path). */
  setEnabled(enabled: boolean): void;
}

export function createActivityGate(wake: () => void): ActivityGate {
  let enabled = true;
  return {
    isEnabled: () => enabled,
    activity: () => {
      if (enabled) wake();
    },
    touchStart: (_x, _y, hasHit) => {
      if (enabled || hasHit) wake();
    },
    touchMove: () => {
      if (enabled) wake();
    },
    touchEnd: () => {
      if (enabled) wake();
    },
    setEnabled: next => {
      enabled = next;
      if (next) wake();
    },
  };
}
