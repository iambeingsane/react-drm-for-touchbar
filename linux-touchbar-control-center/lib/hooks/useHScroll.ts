import { useRef, useState, useEffect } from 'react';

export const TAP_MAX_PX = 10;   // px — max total travel to still count as a tap
export const AXIS_PX = 12;      // px — travel past which we commit to an axis
export const MOM_MIN = 0.5;     // px/frame — release velocity to start momentum
export const MOM_FRICTION = 0.92;
export const MOM_STOP = 0.18;

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function computeVelocity(lastX: number, prevX: number, lastT: number, prevT: number, now: number): number {
  const dt = lastT - prevT;
  if (dt <= 0 || now - lastT > 40) return 0;
  return ((lastX - prevX) / dt) * 16;
}

export function decayVelocity(velocity: number): number {
  return velocity * MOM_FRICTION;
}

export function isTap(dx: number, dy: number, axis: 'h' | 'v' | null): boolean {
  return axis !== 'v' && Math.hypot(dx, dy) <= TAP_MAX_PX;
}

export interface UseHScrollOpts {
  contentWidth: number;
  viewportWidth: number;
  initialScroll?: number;
  onTap?: (x: number, y: number) => void;
  onScroll?: (scrollX: number) => void;
}

export interface UseHScrollReturn {
  scrollX: number;
  maxScroll: number;
  scrollRef: React.MutableRefObject<number>;
  scrollTo: (v: number) => void;
  stopTimers: () => void;
  onTouchStart: (x: number, y: number) => void;
  onTouchMove: (x: number, y: number) => void;
  onTouchEnd: (x: number, y: number) => void;
}

export function useHScroll(opts: UseHScrollOpts): UseHScrollReturn {
  const { contentWidth, viewportWidth, initialScroll = 0, onTap, onScroll } = opts;
  const maxScroll = Math.max(0, contentWidth - viewportWidth);

  const [scrollX, setScrollX] = useState(() => clamp(initialScroll, 0, maxScroll));
  const scrollRef = useRef(scrollX);
  const momTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const touch = useRef<{
    sx: number; sy: number;
    startOff: number;
    startT: number;
    axis: 'h' | 'v' | null;
    lastX: number; lastT: number;
    prevX: number; prevT: number;
  }>({
    sx: 0, sy: 0,
    startOff: 0,
    startT: 0,
    axis: null,
    lastX: 0, lastT: 0,
    prevX: 0, prevT: 0,
  });

  const stopTimers = () => {
    if (momTimer.current) {
      clearInterval(momTimer.current);
      momTimer.current = null;
    }
  };

  useEffect(() => stopTimers, []);

  const scrollTo = (v: number) => {
    stopTimers();
    const next = clamp(v, 0, maxScroll);
    scrollRef.current = next;
    setScrollX(next);
    onScroll?.(next);
  };

  const onTouchStart = (x: number, y: number) => {
    stopTimers();
    const t = touch.current;
    t.sx = x;
    t.sy = y;
    t.startOff = scrollRef.current;
    t.startT = Date.now();
    t.axis = null;
    t.lastX = x;
    t.lastT = t.startT;
    t.prevX = x;
    t.prevT = t.startT;
  };

  const onTouchMove = (x: number, y: number) => {
    const t = touch.current;
    const now = Date.now();
    if (now - t.lastT > 5) {
      t.prevX = t.lastX;
      t.prevT = t.lastT;
    }
    t.lastX = x;
    t.lastT = now;

    const dx = x - t.sx;
    const dy = y - t.sy;

    // Reject vertical-dominant drag
    if (!t.axis && Math.max(Math.abs(dx), Math.abs(dy)) > AXIS_PX) {
      t.axis = Math.abs(dx) >= Math.abs(dy) ? 'h' : 'v';
    }

    if (t.axis === 'v') return;

    if (t.axis === 'h') {
      const next = clamp(t.startOff - dx, 0, maxScroll);
      scrollRef.current = next;
      setScrollX(next);
      onScroll?.(next);
    }
  };

  const onTouchEnd = (x: number, y: number) => {
    const t = touch.current;
    const now = Date.now();
    const dx = x - t.sx;
    const dy = y - t.sy;

    if (isTap(dx, dy, t.axis)) {
      onTap?.(x, y);
    } else if (t.axis === 'h') {
      let vel = computeVelocity(t.lastX, t.prevX, t.lastT, t.prevT, now);
      if (Math.abs(vel) >= MOM_MIN) {
        if (!((vel < 0 && scrollRef.current <= 0) || (vel > 0 && scrollRef.current >= maxScroll))) {
          momTimer.current = setInterval(() => {
            vel *= MOM_FRICTION;
            const cur = scrollRef.current;
            const next = clamp(cur + vel, 0, maxScroll);
            if (Math.abs(vel) < MOM_STOP || next === cur) {
              stopTimers();
              return;
            }
            scrollRef.current = next;
            setScrollX(next);
            onScroll?.(next);
          }, 16);
        }
      }
    }

    t.axis = null;
  };

  return {
    scrollX,
    maxScroll,
    scrollRef,
    scrollTo,
    stopTimers,
    onTouchStart,
    onTouchMove,
    onTouchEnd,
  };
}
