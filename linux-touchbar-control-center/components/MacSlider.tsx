import React, { useState } from 'react';
import { Box, Button } from 'react-drm';
import type { ButtonGestureOptions } from 'react-drm';
import { GlassSurface } from '@/components/GlassButton';
import { GlassThumb } from '@/components/GlassThumb';
import { MAC_SLIDER, MAC_SLIDER_LEAD, macSliderGeometry, macSliderWidth } from '@/lib/utils/macSliderGeometry';

const trackHeight = 10;

export interface MacSliderProps extends Pick<ButtonGestureOptions, 'id' | 'onTouchStart' | 'onTouchMove' | 'onTouchEnd' | 'onTouchCancel'> {
  fill: number;
  trackW: number;
  height: number;
  leftIcon: React.ReactNode;
  rightIcon: React.ReactNode;
  anchored?: boolean;
}

export function MacSlider({
  fill, trackW, height, leftIcon, rightIcon, anchored, id,
  onTouchStart, onTouchMove, onTouchEnd, onTouchCancel,
}: MacSliderProps) {
  const [dragging, setDragging] = useState(false);
  const engaged = dragging || !!anchored;
  const g = macSliderGeometry(fill, trackW);
  const width = macSliderWidth(trackW);
  const bodyH = Math.min(MAC_SLIDER.CONTAINER_H, height);
  const midY = Math.round(bodyH / 2);
  const trackLeft = MAC_SLIDER_LEAD;
  const iconBox = {
    position: 'absolute' as const, top: Math.round((bodyH - MAC_SLIDER.ICON) / 2),
    width: MAC_SLIDER.ICON, height: MAC_SLIDER.ICON, alignItems: 'center' as const, justifyContent: 'center' as const,
  };

  return (
    <Button
      id={id} width={width} height={height} color="transparent" activeColor="transparent"
      style={{ justifyContent: 'center', alignItems: 'center' }}
      onTouchStart={(x, y) => { setDragging(true); onTouchStart?.(x, y); }}
      onTouchMove={onTouchMove}
      onTouchEnd={(x, y) => { setDragging(false); onTouchEnd?.(x, y); }}
      onTouchCancel={() => { setDragging(false); onTouchCancel?.(); }}
    >
      <Box style={{ width, height: bodyH }}>
        <GlassSurface tint="#458ad9" />
        <Box style={{ ...iconBox, left: MAC_SLIDER.PAD }}>{leftIcon}</Box>
        <Box style={{ ...iconBox, left: trackLeft + trackW + MAC_SLIDER.GAP }}>{rightIcon}</Box>

        <Box style={{
          position: 'absolute', left: trackLeft, top: midY - trackHeight / 2,
          width: trackW, height: trackHeight, borderRadius: trackHeight / 2, backgroundColor: '#34353b',
        }}>
          <Box style={{ width: g.filledW, height: trackHeight, borderRadius: trackHeight / 2, backgroundColor: '#3291ff' }} />
        </Box>
        <Box style={{
          position: 'absolute', left: trackLeft + g.thumbX, top: midY - MAC_SLIDER.THUMB_H / 2,
          width: MAC_SLIDER.THUMB_W, height: MAC_SLIDER.THUMB_H,
        }}>
          <GlassThumb pressed={engaged} trackX={g.thumbX}
            width={MAC_SLIDER.THUMB_W} height={MAC_SLIDER.THUMB_H}
            heldWidth={68} heldHeight={42} />
        </Box>
      </Box>
    </Button>
  );
}
