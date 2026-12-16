import { clamp } from '../hooks/useHScroll';

export const DEFAULT_MAGNIFY = 1.18;
export const MAX_FALLOFF_SLOTS = 1.5;
export const FAST_SCROLL_SPEED = 0.35; // px/ms threshold: above = fast flick/scroll, below = slow scrub

/**
 * Computes the scale and vertical lift for an icon at itemIndex given a finger position in slot units.
 * Cosine falloff over +/- 1.5 slots:
 * - Directly under finger (distance 0): scale = maxMagnify, lift = -3 px
 * - 1 slot away: cosine(pi/3) = 0.5 -> intermediate magnification (~1.09x at 1.18)
 * - 1.5 slots away: cosine(pi/2) = 0 -> scale = 1.0, lift = 0 px
 */
export function computeMagnification(
  fingerSlot: number,
  itemSlot: number,
  maxMagnify = DEFAULT_MAGNIFY,
): { scale: number; lift: number } {
  const dist = Math.abs(fingerSlot - itemSlot);
  if (dist >= MAX_FALLOFF_SLOTS) {
    return { scale: 1.0, lift: 0 };
  }
  // Cosine falloff factor from 1 (dist=0) to 0 (dist=1.5)
  const factor = Math.cos((dist * Math.PI) / 3);
  const clampedFactor = Math.max(0, Math.min(1, factor));
  const scale = 1.0 + (maxMagnify - 1.0) * clampedFactor;
  const lift = -3 * clampedFactor;
  return { scale: Math.round(scale * 1000) / 1000, lift: Math.round(lift * 10) / 10 };
}

/**
 * Decides whether an active horizontal gesture is a fast scroll or a slow scrub.
 * When content fits on the bar (canScroll = false), all movement is scrub.
 */
export function decideGestureMode(
  travelX: number,
  durationMs: number,
  canScroll: boolean,
): 'scroll' | 'scrub' {
  if (!canScroll) return 'scrub';
  if (durationMs <= 0) return 'scroll';
  const speed = Math.abs(travelX) / durationMs;
  return speed >= FAST_SCROLL_SPEED ? 'scroll' : 'scrub';
}

/**
 * Determines slide direction for the in-bar title label when hovering changes from prevIndex to nextIndex.
 * Returns +1 (slide in from right), -1 (slide in from left), or 0 (neutral / initial).
 */
export function computeLabelDirection(prevIndex: number, nextIndex: number): number {
  if (prevIndex < 0 || nextIndex < 0) return 0;
  if (nextIndex > prevIndex) return 1;
  if (nextIndex < prevIndex) return -1;
  return 0;
}

/**
 * Launch pop spring physics profile:
 * Returns initial squash and spring settlement configuration.
 */
export function getLaunchPopConfig() {
  return {
    squashScale: 0.25,
    squashDurationMs: 100,
    settleScale: 1.0,
    spring: {
      tension: 400,
      friction: 10,
    },
  };
}
