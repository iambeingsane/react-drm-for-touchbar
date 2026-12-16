// INSOMNIA layer — behind the eye button on the main bar.
// [ 😴 Bar off ]  [ 1h ] [ 2h ] [ 4h ] [ ∞ ]  [ 1:42:10  ✕ end ]   [ ‹ ]
//
// Bar off works with or without the daemon; the duration buttons need it and
// grey out with "Insomnia not running" otherwise. While a session is active
// the end button shows the countdown; a session the daemon took with it in a
// crash is shown as `crashed` until the user next taps the eye.
import React, { useEffect, useState } from 'react';
import { Box, Text } from 'react-drm';
import { GlassButton } from '@/components/GlassButton';
import { MdVisibility } from 'react-icons/md';
import { BackButton } from '@/components/BackButton';
import { useLayers } from '@/layers';
import type { LayerConfig } from '@/lib/routes/loadRoutes';
import { getRendererApi } from '@/lib/services/rendererApi';
import { insomniaStart, insomniaStop, type InsomniaStatus } from '@/lib/services/insomniaClient';
import { useInsomniaStatus, formatCountdown } from '@/lib/hooks/useInsomnia';

export const layerConfig: LayerConfig = {
  leaving:  { outAnim: 'fade' },
  entering: { inAnim: 'fade' },
};

function PillBtn({ label, color, dim, onClick }: {
  label: string; color: string; dim?: boolean; onClick: () => void;
}) {
  return (
    <GlassButton tint={color} style={{ flex: 1, opacity: dim ? 0.55 : 1 }} onClick={onClick}>
      <Text color={dim ? '#a3b2c8' : color} fontSize={15} fontFamily="IosevkaTerm Nerd Font">{label}</Text>
    </GlassButton>
  );
}

export default function InsomniaPage({ width, height }: { width: number; height: number }) {
  const { go } = useLayers();
  const status: InsomniaStatus | null = useInsomniaStatus();
  const [now, setNow] = useState(() => Date.now());

  // The countdown ticks locally between the 5 s status polls (the poll resyncs
  // it against the daemon's endsAt).
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const active = status?.state === 'active';
  const countdown = status ? formatCountdown(status.endsAt, now) : null;
  const daemonRunning = status !== null;
  const crashed = status?.lastEnded?.reason === 'crashed';

  const start = (dur: string): void => {
    insomniaStart(dur);
  };

  return (
    <Box style={{ flex: 1, gap: 6, backgroundColor: '#000' }}>
      <BackButton to="splitted" animation="fade" />

      <PillBtn
        label="😴 Bar off"
        color="#c4b5fd"
        onClick={() => {
          // Gate activity wake and dim the panel BEFORE the black layer lands,
          // so no bright frame of the normal bar flashes in between.
          getRendererApi()?.setActivityWake(false);
          go('baroff', 'fade');
        }}
      />
      <PillBtn label="1h" color="#93c5fd" dim={!daemonRunning} onClick={() => start('1h')} />
      <PillBtn label="2h" color="#93c5fd" dim={!daemonRunning} onClick={() => start('2h')} />
      <PillBtn label="4h" color="#93c5fd" dim={!daemonRunning} onClick={() => start('4h')} />
      <PillBtn label="∞" color="#93c5fd" dim={!daemonRunning} onClick={() => start('forever')} />

      {active ? (
        <GlassButton tint="#ef6476" style={{ flex: 2 }} onClick={() => insomniaStop()}>
          <Text color="#fca5a5" fontSize={15} fontFamily="IosevkaTerm Nerd Font">
            {countdown ?? 'until stopped'}
          </Text>
          <Text color="#f87171" fontSize={14} fontFamily="IosevkaTerm Nerd Font">✕ end</Text>
        </GlassButton>
      ) : (
        <GlassButton style={{ flex: 2 }} onClick={() => go('splitted', 'fade')}>
          <MdVisibility style={{ width: 18, height: 18 }} fill={crashed ? '#f87171' : '#60a5fa'} stroke="none" />
          <Text color={crashed ? '#f87171' : '#93c5fd'} fontSize={13} fontFamily="IosevkaTerm Nerd Font">
            close
          </Text>
        </GlassButton>
      )}
    </Box>
  );
}
