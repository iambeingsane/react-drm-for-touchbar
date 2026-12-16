import React from 'react';
import { Box, easings, motion } from 'react-drm';
import type { MotionValues } from 'react-drm';
import { FaArrowRightLong } from 'react-icons/fa6';
import { MdCheck, MdClose, MdOutlineFingerprint } from 'react-icons/md';
import { GlassSurface } from './GlassButton';

export type TouchIdDisplayState = 'waiting' | 'unknown' | 'match' | 'no-match';
export const TOUCH_ID_GLASS_WIDTH = 86;

const NEUTRAL_TINT = '#aac5e9';
const NEUTRAL_INK = '#edf4ff';
const GLASS_SHELL = '#1c2430';
const MATCH_INK = '#80efae';
const NO_MATCH_INK = '#ff8a98';

export function touchIdGlassLook(state: TouchIdDisplayState) {
  if (state === 'match') {
    return { ink: MATCH_INK, tint: MATCH_INK, Cue: MdCheck, motion: { top: [0, -2, 0] } as MotionValues };
  }
  if (state === 'no-match') {
    return { ink: NO_MATCH_INK, tint: NO_MATCH_INK, Cue: MdClose, motion: { left: [0, -2, 2, 0] } as MotionValues };
  }
  return {
    ink: NEUTRAL_INK, tint: NEUTRAL_TINT, Cue: FaArrowRightLong,
    motion: state === 'waiting' ? { opacity: [0.82, 1] } as MotionValues : undefined,
  };
}

export function touchIdGlassSizes(barHeight: number) {
  const height = Math.max(1, Math.min(48, barHeight - 6));
  return { height, glyph: Math.min(35, height * 0.74), cue: Math.min(17, height * 0.38) };
}

/** Paint only. The caller must supply a trusted verdict explicitly; waiting
 * and unknown never imply a match, and no authentication starts here. */
export function TouchIdGlassIndicator({ state, barHeight }: { state: TouchIdDisplayState; barHeight: number }) {
  const { tint, ink, Cue, motion: movement } = touchIdGlassLook(state);
  const { height, glyph, cue } = touchIdGlassSizes(barHeight);
  const waiting = state === 'waiting';

  return (
    <Box style={{
      position: 'relative', width: TOUCH_ID_GLASS_WIDTH, height,
      borderRadius: height / 2, overflow: 'hidden',
      backgroundColor: GLASS_SHELL, flexDirection: 'row',
      alignItems: 'center', justifyContent: 'center', gap: 4,
    }}>
      <GlassSurface tint={tint} />
      <motion.Box initial={{ left: 0, top: 0, opacity: 1 }}
        animate={{ left: 0, top: 0, opacity: 1, ...movement }} animateOnMount={true}
        transition={{ duration: waiting ? 130 : 75, ease: easings.easeInOutQuad }}
        style={{ position: 'relative', width: glyph, height: glyph }}>
        <MdOutlineFingerprint style={{ width: glyph, height: glyph }} fill={ink} stroke="none" />
      </motion.Box>
      <motion.Box initial={{ left: 0 }}
        animate={{ left: waiting ? [0, 2, 0] : 0 }} animateOnMount={true}
        transition={{ duration: 85, ease: easings.easeInOutQuad }}
        style={{ position: 'relative', width: cue, height: cue }}>
        <Cue style={{ width: cue, height: cue, opacity: waiting ? 0.78 : 1 }} fill={ink} stroke="none" />
      </motion.Box>
    </Box>
  );
}
