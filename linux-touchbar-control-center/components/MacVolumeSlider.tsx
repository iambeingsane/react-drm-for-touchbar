import React from 'react';
import { LuVolume, LuVolume2 } from 'react-icons/lu';
import { MacSlider, type MacSliderProps } from '@/components/MacSlider';

const iconStyle = { width: 26, height: 26 };

export function MacVolumeSlider(props: Omit<MacSliderProps, 'leftIcon' | 'rightIcon'>) {
  return (
    <MacSlider
      {...props}
      leftIcon={<LuVolume style={iconStyle} stroke="#b4cbe3" />}
      rightIcon={<LuVolume2 style={iconStyle} stroke="#edf6ff" />}
    />
  );
}
