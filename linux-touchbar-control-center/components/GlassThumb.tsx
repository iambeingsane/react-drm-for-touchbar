import React, { useLayoutEffect, useRef } from 'react';
import { animated, springTo, Svg, useSpring, useSpringValue } from 'react-drm';
import { DRAG, lensProgress, PRESS, saturate } from '@/components/glassMotion';

const fill = { position: 'absolute', width: '100%', height: '100%' } as const;

// The native renderer starts with the actual track, then composites a curved
// enlargement of its two halves underneath the lens highlights during a drag.
const refraction = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40" preserveAspectRatio="none">
  <path fill="#3291ff" d="M0 15 Q16 10 40 13 V27 Q16 30 0 25Z"/>
  <path fill="#484b54" d="M80 15 Q64 10 40 13 V27 Q64 30 80 25Z"/>
  <path fill="none" stroke="#97caff" stroke-opacity=".65" d="M0 15 Q16 10 40 13"/>
</svg>`;

const lens = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
  <defs>
    <linearGradient id="face" x2=".06" y2="1">
      <stop stop-color="white" stop-opacity=".77"/>
      <stop offset=".19" stop-color="#c3ddff" stop-opacity=".22"/>
      <stop offset=".52" stop-color="#f5fbff" stop-opacity=".04"/>
      <stop offset=".78" stop-color="#7ebaff" stop-opacity=".13"/>
      <stop offset="1" stop-color="#dbefff" stop-opacity=".57"/>
    </linearGradient>
    <linearGradient id="edge" x2=".56" y2="1">
      <stop stop-color="white"/>
      <stop offset=".38" stop-color="#c5deff" stop-opacity=".43"/>
      <stop offset=".76" stop-color="#a6cdfc" stop-opacity=".5"/>
      <stop offset="1" stop-color="white"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" rx="23" fill="url(#face)" stroke="url(#edge)" stroke-width="3"/>
</svg>`;

// Use the same motion for direct drags and a drag that started on the home key.
// External volume updates should never leave a moving highlight on the bar.
function useStretch(trackX: number | undefined, pressed: boolean) {
  const previous = useRef({ x: trackX, time: 0 });
  const stretch = useSpringValue(0, { config: DRAG });
  useLayoutEffect(() => {
    const now = performance.now();
    const last = previous.current;
    previous.current = { x: trackX, time: now };
    if (!pressed || trackX === undefined || last.x === undefined || trackX === last.x) {
      stretch.start(0);
      return;
    }
    const speed = (trackX - last.x) * 1000 / Math.max(12, now - last.time);
    stretch.start(Math.max(-0.04, Math.min(0.04, speed * 0.00009)));
    const timer = setTimeout(() => { stretch.start(0); }, 80);
    return () => clearTimeout(timer);
  }, [trackX, pressed, stretch]);
  return stretch;
}

interface GlassThumbProps {
  pressed: boolean;
  width: number;
  height: number;
  heldWidth: number;
  heldHeight: number;
  trackX?: number;
}

// Place this inside the resting thumb's bounds. Both axes grow about its
// centre, independently of the gesture's coordinate mapping.
export function GlassThumb({ pressed, width, height, heldWidth, heldHeight, trackX }: GlassThumbProps) {
  const { lift } = useSpring({ from: { lift: 0 }, lift: pressed ? 1 : 0, config: PRESS });
  const stretch = useStretch(trackX, pressed);
  const growX = springTo([lift, stretch], (amount, velocity) =>
    Math.round(((heldWidth - width) * lensProgress(amount) + heldWidth * Math.abs(velocity)) / 2));
  const growY = springTo([lift, stretch], (amount, velocity) =>
    Math.round(((heldHeight - height) * lensProgress(amount) - heldHeight * Math.abs(velocity) * 0.45) / 2));
  return (
    <animated.Box style={{
      position: 'absolute', left: growX.to(x => -x), top: growY.to(y => -y),
      width: growX.to(x => width + 2 * x), height: growY.to(y => height + 2 * y),
      alignItems: 'center', justifyContent: 'center', overflow: 'hidden', borderRadius: 23,
    }}>
      <animated.Box style={{ ...fill, opacity: lift.to(saturate) }}>
        {trackX !== undefined && <Svg src={refraction} style={fill} />}
        <Svg src={lens} style={fill} />
        <animated.Box style={{
          position: 'absolute', top: 3, left: stretch.to(v => Math.round(heldWidth * 0.28 + v * 280)),
          width: 19, height: 2, borderRadius: 1, backgroundColor: '#ffffffbd',
        }} />
      </animated.Box>
      <animated.Box style={{
        ...fill, backgroundColor: '#ffffff', borderColor: '#e9ebef', borderWidth: 1,
        borderRadius: 23, opacity: lift.to(v => 1 - saturate(v)),
      }} />
    </animated.Box>
  );
}
