import React, { useEffect, useRef, useState } from 'react';
import { animated, Box, easings, useSpringValue, addFluidObserver, removeFluidObserver } from 'react-drm';
import type { FluidEvent } from 'react-drm';
import { useTouchIdPrompt } from '@/lib/hooks/useTouchIdStatus';
import { TouchIdGlassIndicator } from './TouchIdGlassIndicator';

const TOUCH_ID_WIDTH = 100;
export const TOUCH_ID_ENTER_MS = 260;
export const TOUCH_ID_EXIT_MS = 300;

export function touchIdTransition(entering: boolean) {
  return {
    duration: entering ? TOUCH_ID_ENTER_MS : TOUCH_ID_EXIT_MS,
    ease: entering ? easings.easeOutCubic : easings.easeInOutQuad,
  };
}

export interface TouchIdDeductInfo {
  /** true while the fingerprint block is active (deducting width). */
  active: boolean;
  /** Target width the block occupies when active (0 otherwise). */
  blockWidth: number;
  /** Live spring value of the deducted width, per frame while animating. */
  liveDeduct: number;
}

/**
 * The passive Touch ID fingerprint prompt. It does NOT
 * render the page slot — it reports the width it's deducting (and whether it's
 * active) through `onDeduct` so the layout can size its own children column
 * alongside it. Renders as a fragment so its children stay direct siblings of
 * the layout's children slot.
 */
export function TouchIdGate({ width, height, onDeduct }: {
  width: number;
  height: number;
  onDeduct?: (info: TouchIdDeductInfo) => void;
}) {
  const prompt = useTouchIdPrompt();
  const active = prompt !== 'idle';
  const tone = prompt === 'matched' ? 'match' : prompt === 'failed' ? 'no-match'
    : active ? 'waiting' : 'unknown';
  // The same spring drives the pill and the page's live width deduction.
  // Waiting/pending and the actual verdict share this one width animation.
  // The display state owns the bounded window and alone decides when to close.
  const TOUCH_BLOCK_WIDTH = active ? TOUCH_ID_WIDTH : 0;
  const deductSpring = useSpringValue(0);
  const [liveDeduct, setLiveDeduct] = useState(0);
  useEffect(() => {
    const { duration, ease } = touchIdTransition(active);
    void deductSpring.start({ to: TOUCH_BLOCK_WIDTH, config: { duration, easing: ease } });
  }, [TOUCH_BLOCK_WIDTH, deductSpring, active]);
  useEffect(() => {
    const obs: { eventObserved(e: FluidEvent<number>): void } = {
      eventObserved(e) {
        if ('value' in e) setLiveDeduct((e as { value: number }).value);
      },
    };
    addFluidObserver(deductSpring, obs);
    return () => removeFluidObserver(deductSpring, obs);
  }, [deductSpring]);
  // Only touch the parent when something actually changed, so the callback
  // fires on real transitions/frames, not on every parent render.
  const prev = useRef<TouchIdDeductInfo>({ active: false, blockWidth: 0, liveDeduct: 0 });
  useEffect(() => {
    const info: TouchIdDeductInfo = { active: active, blockWidth: TOUCH_BLOCK_WIDTH, liveDeduct };
    const p = prev.current;
    if (info.active !== p.active || info.blockWidth !== p.blockWidth || info.liveDeduct !== p.liveDeduct) {
      prev.current = info;
      onDeduct?.(info);
    }
  }, [active, TOUCH_BLOCK_WIDTH, liveDeduct, onDeduct]);

  if (!active && liveDeduct <= 0) return null;
  return (
    <animated.Box width={deductSpring}
      style={{ alignSelf: 'flex-end', height, justifyContent: 'flex-end', overflow: 'hidden',
        opacity: deductSpring.to(n => Math.max(0, Math.min(1, n / TOUCH_ID_WIDTH))) }}>
      <Box style={{ width: TOUCH_ID_WIDTH, height, alignItems: 'center', justifyContent: 'center' }}>
        <TouchIdGlassIndicator state={tone} barHeight={height} />
      </Box>
    </animated.Box>
  );
}
