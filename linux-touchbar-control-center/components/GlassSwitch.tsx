import React, { useLayoutEffect, useRef, useState } from 'react';
import { animated, Box, Text, useButtonGesture, useSpringValue } from 'react-drm';
import { GlassThumb } from '@/components/GlassThumb';
import { DRAG, glassSpring, saturate } from '@/components/glassMotion';

// Half-scale version of the kit's 137 × 60 switch, rounded to whole pixels.
const track = { width: 68, height: 30, borderRadius: 15 };
const knob = { width: 40, height: 26 };
const pad = (track.height - knob.height) / 2;
const travel = track.width - knob.width - 2 * pad;
const slide = glassSpring(15, 0.7);

interface GlassSwitchProps {
  id: string;
  label: string;
  width: number;
  height: number;
  checked: boolean;
  busy: boolean;
  onChange: (checked: boolean) => void;
  onTouchStart: () => void;
  onTouchEnd: () => void;
}

export function GlassSwitch({ id, label, width, height, checked, busy, onChange, onTouchStart, onTouchEnd }: GlassSwitchProps) {
  const position = useSpringValue(Number(checked));
  const [dragTo, setDragTo] = useState<number | null>(null);
  const [travelling, setTravelling] = useState(false);
  const drag = useRef<{ start: number; sample: number; time: number; moved: boolean } | null>(null);
  const next = useRef(checked);

  useLayoutEffect(() => {
    const target = dragTo ?? Number(checked);
    const crossing = dragTo === null && Math.abs(position.get() - target) > 0.08;
    setTravelling(crossing);
    position.start({
      to: target, config: dragTo === null ? slide : DRAG,
      onChange: ({ value }) => {
        if (crossing && Math.abs(value - target) <= 0.08) setTravelling(false);
      },
    });
  }, [checked, dragTo, position]);

  function finish() {
    drag.current = null;
    setDragTo(null);
    onTouchEnd();
  }

  const { nodeRef } = useButtonGesture({
    id, width, height,
    onTouchStart(x) {
      next.current = checked;
      if (busy) return;
      onTouchStart();
      drag.current = { start: x, sample: x, time: performance.now(), moved: false };
      setDragTo(Number(checked));
    },
    onTouchMove(x) {
      const touch = drag.current;
      if (!touch) return;
      const dx = x - touch.start;
      if (!touch.moved && Math.abs(dx) < 3) return;
      touch.moved = true;
      const now = performance.now();
      if (now - touch.time > 80) {
        touch.sample = x;
        touch.time = now;
      }
      setDragTo(saturate(Number(checked) + dx / travel));
    },
    onTouchEnd(x) {
      const touch = drag.current;
      if (!touch) return;
      const elapsed = performance.now() - touch.time;
      const speed = elapsed > 0 && elapsed <= 160 ? (x - touch.sample) / elapsed : 0;
      const fraction = Number(checked) + (x - touch.start) / travel;
      if (!touch.moved) next.current = !checked;
      else if (Math.abs(speed) >= 0.11) next.current = speed > 0;
      else next.current = fraction > 0.5;
      finish();
    },
    onTouchCancel: finish,
    // The registry checks release bounds before committing the intent.
    onClick() {
      if (!busy && next.current !== checked) onChange(next.current);
    },
  });

  return (
    <Box ref={nodeRef} id={id} width={width} height={height}
      style={{ alignItems: 'center', justifyContent: 'center', gap: 12 }}>
      <Box style={{ width: 58, alignItems: 'center', justifyContent: 'center' }}>
        <Text color="#f5f5f7" fontSize={16}>{busy ? 'Wait…' : label}</Text>
      </Box>
      <Box style={{ ...track, backgroundColor: '#34353b' }}>
        <animated.Box style={{ ...track, position: 'absolute', backgroundColor: '#3291ff', opacity: position.to(saturate) }} />
        <animated.Box style={{ ...knob, position: 'absolute', top: pad, left: position.to(v => pad + Math.round(v * travel)) }}>
          <GlassThumb {...knob} pressed={dragTo !== null || travelling} heldWidth={62} heldHeight={40} />
        </animated.Box>
      </Box>
    </Box>
  );
}
