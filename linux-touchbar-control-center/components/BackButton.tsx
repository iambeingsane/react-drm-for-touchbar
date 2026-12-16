import React from 'react';
import { LuX } from 'react-icons/lu';
import { GlassButton } from '@/components/GlassButton';
import { useLayers } from '@/layers';
import type { LayerAnimation, SwitchOptions } from '@/layers';

export function BackButton({
  to = 'splitted',
  animation,
  switchOptions,
}: {
  to?: string;
  animation?: LayerAnimation;
  switchOptions?: SwitchOptions;
}) {
  const { go } = useLayers();
  return (
    <GlassButton
      width={60} height={56}
      onClick={() => go(to, switchOptions ?? animation)}
    >
      <LuX style={{ width: 28, height: 28 }} stroke="#edf4ff" />
    </GlassButton>
  );
}
