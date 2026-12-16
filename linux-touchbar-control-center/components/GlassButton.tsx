import React, { createContext, forwardRef, useContext, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { animated, Box, LayoutContext, Svg, useButtonGesture, useSpringValue } from 'react-drm';
import type { BoxNode, ButtonGestureOptions, Style } from 'react-drm';
import { glassSpring, PRESS, saturate, SWELL_X, SWELL_Y } from '@/components/glassMotion';

// Cairo caches these lenses by source and size. Keep the rim one pixel
// across on a single key and on a whole group of controls.
const cover = { position: 'absolute', width: '100%', height: '100%', zIndex: -1 } as const;
const rect = 'width="100%" height="100%" rx="27"';
interface SurfaceProps { tint?: string; selected?: boolean }

export function GlassSurface({ tint = '#aac5e9', selected = false }: SurfaceProps) {
  const src = useMemo(() => {
    const id = `glass-${tint.slice(1)}-${selected ? 'on' : 'off'}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
      <defs>
        <linearGradient id="${id}-depth" x2="0" y2="1">
          <stop stop-color="#51545e"/>
          <stop offset=".09" stop-color="#32343b"/>
          <stop offset=".44" stop-color="#202127"/>
          <stop offset=".79" stop-color="#17181c"/>
          <stop offset="1" stop-color="#34363e"/>
        </linearGradient>
        <radialGradient id="${id}-light" cx=".73" cy="1.12" r=".92">
          <stop stop-color="${tint}" stop-opacity=".48"/>
          <stop offset=".54" stop-color="${tint}" stop-opacity=".13"/>
          <stop offset="1" stop-color="${tint}" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="${id}-rim" x2=".65" y2="1">
          <stop stop-color="white" stop-opacity=".95"/>
          <stop offset=".19" stop-color="#e2f1ff" stop-opacity=".4"/>
          <stop offset=".45" stop-color="#b7d2ff" stop-opacity=".1"/>
          <stop offset=".8" stop-color="${tint}" stop-opacity=".43"/>
          <stop offset="1" stop-color="white" stop-opacity=".85"/>
        </linearGradient>
      </defs>
      <rect ${rect} fill="url(#${id}-depth)"/>
      <rect ${rect} fill="${tint}" opacity="${selected ? .72 : .045}"/>
      <rect ${rect} fill="url(#${id}-light)" stroke="url(#${id}-rim)" stroke-width="2"/>
    </svg>`;
  }, [tint, selected]);
  return <Svg src={src} style={cover} />;
}

const light = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">
  <defs>
    <radialGradient id="touch-glow" cy=".36" r=".5">
      <stop stop-color="white" stop-opacity=".62"/>
      <stop offset=".48" stop-color="#c9e6ff" stop-opacity=".29"/>
      <stop offset="1" stop-color="#a0ceff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#touch-glow)"/>
</svg>`;

interface LensGesture {
  start: (x: number) => void;
  release: (cancelled: boolean) => void;
}

const SharedLens = createContext<React.RefObject<LensGesture> | null>(null);
const rise = glassSpring(24, 1);
const fade = glassSpring(8, 1);
const cancel = glassSpring(30, 1);

// The lens is a separate paint layer. Its size never feeds back into the
// layout of a key, its hit area or the live layout editor's drag targets.
const ButtonLens = forwardRef<LensGesture, SurfaceProps>(function ButtonLens(props, ref) {
  const layout = useContext(LayoutContext);
  const node = useRef<BoxNode>(null);
  const origin = useRef(0);
  const started = useRef(0);
  const releaseTimer = useRef<ReturnType<typeof setTimeout>>();
  const x = useSpringValue(0);
  const y = useSpringValue(0);
  const press = useSpringValue(0);
  const glow = useSpringValue(0);

  useEffect(() => () => clearTimeout(releaseTimer.current), []);
  useImperativeHandle(ref, () => ({
    start(touchX) {
      clearTimeout(releaseTimer.current);
      const bounds = node.current && layout.current.get(node.current);
      origin.current = bounds ? touchX - bounds.x - bounds.w / 2 : 0;
      started.current = performance.now();
      x.start({ to: 1, config: SWELL_X });
      y.start({ to: 1, config: SWELL_Y });
      press.start({ to: 1, config: PRESS });
      glow.start({ from: Math.min(glow.get(), 0.45), to: 1, reset: true, config: rise });
    },
    release(cancelled) {
      // Give even a quick tap time to swell. A swipe cancels immediately.
      const settle = () => {
        x.start({ to: 0, config: cancelled ? cancel : SWELL_X });
        y.start({ to: 0, config: cancelled ? cancel : SWELL_Y });
        press.start({ to: 0, config: cancelled ? cancel : PRESS });
        glow.start({ to: 0, config: cancelled ? cancel : fade });
      };
      const remaining = 160 - (performance.now() - started.current);
      if (cancelled || remaining <= 0) settle();
      else releaseTimer.current = setTimeout(settle, remaining);
    },
  }));

  return (
    <animated.Box ref={node} style={{
      ...cover,
      paddingHorizontal: x.to(v => Math.max(0, Math.round(4 - 3.5 * v))),
      paddingVertical: y.to(v => Math.max(0, Math.round(4 - 3 * v))),
    }}>
      <Box style={{ flex: 1, overflow: 'hidden', borderRadius: 27, alignItems: 'center', justifyContent: 'center' }}>
        <GlassSurface {...props} />
        <animated.Box style={{
          ...cover, borderColor: '#eff6ff', borderRadius: 27, borderWidth: 1,
          backgroundColor: '#ffffff0d', opacity: press.to(v => 0.48 * saturate(v)),
        }} />
        <animated.Box style={{
          position: 'relative', height: 76, width: press.to(v => Math.round(94 + 62 * saturate(v))),
          left: glow.to(() => Math.round(origin.current)), opacity: glow.to(saturate),
        }}>
          <Svg src={light} style={cover} />
        </animated.Box>
      </Box>
    </animated.Box>
  );
});

export function GlassButtonGroup({ style, tint, children }: {
  style?: Style; tint?: string; children: React.ReactNode;
}) {
  const lens = useRef<LensGesture>(null);
  return (
    <Box style={style}>
      <ButtonLens ref={lens} tint={tint} />
      <SharedLens.Provider value={lens}>{children}</SharedLens.Provider>
    </Box>
  );
}

interface GlassButtonProps extends ButtonGestureOptions, SurfaceProps {
  style?: Style;
  children: React.ReactNode;
}

export function GlassButton({ children, style, tint, selected, ...gesture }: GlassButtonProps) {
  const group = useContext(SharedLens);
  const ownLens = useRef<LensGesture>(null);
  const lens = group ?? ownLens;
  const { nodeRef } = useButtonGesture({
    ...gesture,
    onTouchStart(x, y) {
      lens.current?.start(x);
      gesture.onTouchStart?.(x, y);
    },
    onTouchEnd(x, y) {
      lens.current?.release(false);
      gesture.onTouchEnd?.(x, y);
    },
    onTouchCancel() {
      lens.current?.release(true);
      gesture.onTouchCancel?.();
    },
  });

  return (
    <Box ref={nodeRef} id={gesture.id} width={gesture.width} height={gesture.height}
      style={{ alignItems: 'center', justifyContent: 'center', gap: 6, ...style }}>
      {!group && <ButtonLens ref={ownLens} tint={tint} selected={selected} />}
      {group && selected && <Box style={{ ...cover, padding: 6 }}>
        <Box style={{ flex: 1, backgroundColor: tint, borderRadius: 22 }} />
      </Box>}
      {children}
    </Box>
  );
}
