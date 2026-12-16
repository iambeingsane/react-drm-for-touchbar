// BAR OFF — the user's idea: everything disappears, the bar is black except a
// dim closed eye. The Touch Bar backlight sits at its lowest NON-zero level
// (never 0 — a 0 backlight makes the panel silently ignore taps, so the eye
// could never be tapped to exit). Keyboard, mouse and touchpad activity do
// not wake it (the renderer's activity gate is off); only a tap on the eye
// exits. Fn still works (F-keys show while held, releasing returns here).
// The eye drifts with the renderer's existing pixel-shift timer; nothing else
// redraws. Not persisted: a restart comes up normal.
import React from 'react';
import { Box, Button } from 'react-drm';
import { MdVisibilityOff } from 'react-icons/md';
import { go } from '@/lib/routes/router-registry';
import { getRendererApi } from '@/lib/services/rendererApi';

export default function BarOffPage() {
  const exit = (): void => {
    // Restore activity wake + the active backlight level, then the normal bar.
    getRendererApi()?.setActivityWake(true);
    go('splitted', 'fade');
  };

  return (
    <Box style={{ flex: 1, backgroundColor: '#000000', alignItems: 'center', justifyContent: 'center' }}>
      <Button
        id="barOffExit"
        barOffExit
        color="#000000"
        activeColor="#0d0d12"
        borderColor="#262626"
        borderWidth={1}
        style={{ width: 90, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 }}
        onClick={exit}
      >
        <MdVisibilityOff style={{ width: 32, height: 32 }} fill="#e6e6e6" stroke="none" />
      </Button>
    </Box>
  );
}
