import React, { useRef, useEffect, useState } from 'react';
import { Box, Text } from 'react-drm';
import { useAtomValue } from 'jotai';
import { BackButton } from '@/components/BackButton';
import { GlassButton } from '@/components/GlassButton';
import { GlassSwitch } from '@/components/GlassSwitch';
import { MacVolumeSlider } from '@/components/MacVolumeSlider';
import { MAC_SLIDER_LEAD, macSliderWidth } from '@/lib/utils/macSliderGeometry';
import { useLayers } from '@/layers';
import { useVolumeControl, readVolume, TRACK_W, clampVolume } from '@/lib/hooks/useVolume';
import { channelAudio, type ChannelState, type Side } from '@/lib/services/channelAudio';
import { audioTrackAnchorAtom, ANCHOR_TRACK_W } from '@/store/audioTrackAnchor';
import type { LayerConfig } from '@/lib/routes/loadRoutes';

export const layerConfig: LayerConfig = {
  leaving: { outAnim: 'fade' }, entering: { inAnim: 'fade' },
};

export default function AudioSliderLayer({ width, height }: { width: number; height: number }) {
  const { go } = useLayers();
  const { vol, setVolume, syncVolume } = useVolumeControl();
  const anchor = useAtomValue(audioTrackAnchorAtom);
  const [state, setState] = useState<ChannelState | null>(null);
  const [error, setError] = useState('');
  const [pendingMono, setPendingMono] = useState<boolean | null>(null);
  const busy = useRef(false);
  const writes = useRef(0);
  const refreshing = useRef(false);
  const mounted = useRef(true);
  const lastReadError = useRef('');
  const drags = useRef<Partial<Record<Side | 'combined', { x: number; v: number }>>>({});
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function clearHideTimer() {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = null;
  }
  function scheduleHide() {
    clearHideTimer();
    if (busy.current || Object.keys(drags.current).length) return;
    hideTimer.current = setTimeout(() => go('splitted', 'fade'), 5000);
  }

  async function refresh() {
    if (refreshing.current || busy.current || writes.current || Object.keys(drags.current).length) return;
    refreshing.current = true;
    try {
      const next = await channelAudio.inspect();
      if (mounted.current && !busy.current && !writes.current && !Object.keys(drags.current).length) {
        setState(next);
        lastReadError.current = '';
        syncVolume(readVolume());
        setError('');
      }
    } catch (err) {
      const message = String(err);
      if (lastReadError.current !== message) console.error('[audio-slider] read:', message);
      lastReadError.current = message;
      if (mounted.current) { setState(null); setError('Audio unavailable'); }
    } finally { refreshing.current = false; }
  }

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);
    scheduleHide();
    return () => { mounted.current = false; clearHideTimer(); clearInterval(timer); };
  }, []);
  // Also covers the volume button's anchored long-press gesture.
  useEffect(() => { scheduleHide(); }, [vol]);

  async function toggleMono(next: boolean) {
    if (busy.current) return;
    if (!state || next === state.mono) return;
    busy.current = true;
    setPendingMono(next);
    setError('');
    clearHideTimer();
    try {
      await channelAudio.setMono(next);
      if (mounted.current) {
        setState(await channelAudio.inspect());
        syncVolume(readVolume());
      }
    } catch (err) {
      console.error('[audio-slider] mono:', err);
      if (mounted.current) setError('Mono switch failed — try again');
    } finally {
      busy.current = false;
      if (mounted.current) { setPendingMono(null); scheduleHide(); }
    }
  }

  function updateSide(side: Side, value: number) {
    if (!state) return;
    setState(previous => previous ? { ...previous, [side]: value } : previous);
    writes.current++;
    void channelAudio.setChannel(state.output.name, side, value).catch(err => {
      console.error('[audio-slider] channel:', err);
      if (mounted.current) setError('Volume change failed — try again');
    }).finally(() => { writes.current--; });
  }

  const split = !anchor && !!state?.stereo && !state.mono;
  // Leave room for the close button, mono toggle, labels and two containers.
  const sideTrackW = Math.max(80, Math.min(700, Math.floor((width - 340) / 2) - 2 * MAC_SLIDER_LEAD));
  const activeTrackW = anchor ? ANCHOR_TRACK_W : Math.min(TRACK_W, Math.max(80, width - 700));

  function slider(key: Side | 'combined', value: number, trackW: number) {
    return <MacVolumeSlider
      id={`volume-${key}`}
      fill={value} trackW={trackW} height={height} anchored={!!anchor}
      onTouchStart={x => {
        if (busy.current) return;
        clearHideTimer();
        drags.current[key] = { x, v: value };
      }}
      onTouchMove={x => {
        const drag = drags.current[key];
        if (!drag || busy.current) return;
        const next = clampVolume(drag.v + (x - drag.x) / trackW);
        if (key === 'combined') setVolume(next);
        else updateSide(key, next);
        drags.current[key] = { x, v: next };
      }}
      onTouchEnd={() => { delete drags.current[key]; scheduleHide(); }}
      onTouchCancel={() => { delete drags.current[key]; scheduleHide(); }}
    />;
  }

  return <Box style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
    <BackButton to="splitted" animation="fade" />
    {!anchor && (state ? (
      <GlassSwitch id="volume-mono" width={148} height={height} label="Mono"
        checked={pendingMono ?? state.mono} busy={pendingMono !== null}
        onChange={next => void toggleMono(next)} onTouchStart={clearHideTimer} onTouchEnd={scheduleHide} />
    ) : (
      <GlassButton id="volume-mono" width={148} height={height} onClick={() => void refresh()}>
        <Text color="#ffffff" fontSize={14}>{error ? 'Audio error' : 'Loading…'}</Text>
      </GlassButton>
    ))}
    <Box style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16 }}>
      {anchor ? <Box style={{ width: macSliderWidth(activeTrackW), height }} /> : split ? <>
        <Text color="#cccccc" fontSize={22}>L</Text>{slider('left', state!.left, sideTrackW)}
        <Text color="#cccccc" fontSize={22}>R</Text>{slider('right', state!.right, sideTrackW)}
      </> : <>
        {slider('combined', vol, activeTrackW)}
        <Text color="#cccccc" fontSize={16}>{error || (!state ? 'Checking audio…' : state.mono ? 'Both ears' : 'Stereo profile needed for L/R')}</Text>
      </>}
      {split && error && <Text color="#ff8888" fontSize={14}>{error}</Text>}
    </Box>
    {anchor && <Box style={{ position: 'absolute', left: anchor.x - MAC_SLIDER_LEAD, top: 0, height }}>
      {slider('combined', vol, activeTrackW)}
    </Box>}
  </Box>;
}
