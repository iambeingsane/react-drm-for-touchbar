import React, { useState, useRef, useEffect } from 'react';
import { Box } from 'react-drm';
import { LuSunDim, LuSun, LuKeyboard } from 'react-icons/lu';
import { BackButton } from '@/components/BackButton';
import { MacSlider } from '@/components/MacSlider';
import { useLayers } from '@/layers';
import { useDisplayBrightnessControl, readBrightness, DISPLAY_DEVICE, KEYBOARD_DEVICE } from '@/lib/hooks/useBrightness';
import { applyBrightness } from '@/lib/services/brightness';
import type { LayerConfig } from '@/lib/routes/loadRoutes';

export const layerConfig: LayerConfig = {
  leaving:  { outAnim: 'fade' },
  entering: { inAnim:  'fade' },
};

const AUTO_HIDE_MS = 5000;
const TRACK_W = 700;

interface BrightnessControlProps {
  value: number;
  /** Small icon at the left (dim) end and larger one at the right (bright) end. */
  leftIcon: React.ReactNode;
  rightIcon: React.ReactNode;
  height: number;
  dragRef: React.MutableRefObject<{ x: number; v: number } | null>;
  onChange: (value: number) => void;
  onInteractionStart: () => void;
  onInteractionEnd: () => void;
}

function BrightnessControl({
  value,
  leftIcon,
  rightIcon,
  height,
  dragRef,
  onChange,
  onInteractionStart,
  onInteractionEnd,
}: BrightnessControlProps) {
  function clamp(v: number) { return Math.max(0, Math.min(1, v)); }

  function onMove(x: number) {
    if (!dragRef.current) return;
    const next = clamp(dragRef.current.v + (x - dragRef.current.x) / TRACK_W);
    onChange(next);
    dragRef.current = { x, v: next };
  }

  function finishDrag() {
    dragRef.current = null;
    onInteractionEnd();
  }

  return (
    <MacSlider
      fill={value}
      leftIcon={leftIcon}
      rightIcon={rightIcon}
      trackW={TRACK_W}
      height={height}
      onTouchStart={(x) => {
        onInteractionStart();
        dragRef.current = { x, v: value };
      }}
      onTouchMove={onMove}
      onTouchEnd={finishDrag}
      onTouchCancel={finishDrag}
    />
  );
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function BrightnessSliderLayer({ width, height }: { width: number; height: number }) {
  const { go } = useLayers();
  const { brightness: displayBrightness, setBrightness: updateDisplay, syncBrightness } = useDisplayBrightnessControl();
  const [keyboardBrightness, setKeyboardBrightness] = useState(() => readBrightness(KEYBOARD_DEVICE));
  const displayDrag = useRef<{ x: number; v: number } | null>(null);
  const keyboardDrag = useRef<{ x: number; v: number } | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearHideTimer() {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }

  function scheduleHide() {
    clearHideTimer();
    hideTimer.current = setTimeout(() => {
      displayDrag.current = null;
      keyboardDrag.current = null;
      go('splitted', 'fade');
    }, AUTO_HIDE_MS);
  }

  // Reset the inactivity countdown on every display-brightness change — covers
  // both a drag on this layer's own track and one still being driven by the
  // splitted layer's brightness button (long-press-and-drag), which never
  // touches this track directly so onInteractionStart/End below never fire.
  useEffect(() => {
    scheduleHide();
  }, [displayBrightness]);

  useEffect(() => {
    scheduleHide();
    const id = setInterval(() => {
      if (!displayDrag.current) {
        const current = readBrightness(DISPLAY_DEVICE);
        syncBrightness(previous => Math.abs(previous - current) > 0.01 ? current : previous);
      }
      if (!keyboardDrag.current) {
        const current = readBrightness(KEYBOARD_DEVICE);
        setKeyboardBrightness(previous => Math.abs(previous - current) > 0.01 ? current : previous);
      }
    }, 500);
    return () => {
      clearHideTimer();
      clearInterval(id);
    };
  }, []);

  function updateKeyboard(value: number) {
    setKeyboardBrightness(value);
    applyBrightness(KEYBOARD_DEVICE, value, 0);
  }

  const icon = { width: 28, height: 28 };
  const small = { width: 23, height: 23 };

  return (
    <Box style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
      <BackButton to="splitted" animation="fade" />
      <Box style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 20 }}>
        <BrightnessControl
          value={keyboardBrightness}
          leftIcon={<LuKeyboard style={small} stroke="#b4cbe3" />}
          rightIcon={<LuKeyboard style={icon} stroke="#edf6ff" />}
          height={height}
          dragRef={keyboardDrag}
          onChange={updateKeyboard}
          onInteractionStart={clearHideTimer}
          onInteractionEnd={scheduleHide}
        />
        <BrightnessControl
          value={displayBrightness}
          leftIcon={<LuSunDim style={icon} stroke="#c6d5e6" />}
          rightIcon={<LuSun style={icon} stroke="#ffe398" />}
          height={height}
          dragRef={displayDrag}
          onChange={updateDisplay}
          onInteractionStart={clearHideTimer}
          onInteractionEnd={scheduleHide}
        />
      </Box>
    </Box>
  );
}
