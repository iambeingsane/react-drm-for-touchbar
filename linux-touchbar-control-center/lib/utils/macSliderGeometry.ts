// Pure geometry for the macOS-style Touch Bar volume slider (no React, no
// drawing) so it can be unit tested. Proportions follow the macOS Touch Bar
// volume slider: a dark rounded container holding a small speaker icon at the
// left end, a thin line with a white rounded-rectangle thumb, and a louder
// speaker icon at the right end. Filled part (left of the thumb) is a slightly
// thicker blue line, the empty part a thinner grey one.

export const MAC_SLIDER = {
  /** Thumb: a rounded rectangle, wider than tall. Even width keeps its centre on a whole pixel. */
  THUMB_W: 44,
  THUMB_H: 32,
  THUMB_RADIUS: 8,
  /** Even heights so both lines centre on the same whole pixel. */
  LINE_FILLED_H: 4,
  LINE_EMPTY_H: 2,
  /** Container (the dark rounded pill behind everything). */
  CONTAINER_H: 46,
  CONTAINER_RADIUS: 13,
  /** Space between container edge and icon, icon size, and icon-to-track gap. */
  PAD: 18,
  /** Icon box. Glyphs inside are drawn at about 28 px (24-30 for the keyboard); 22 was too small to read on the 60 px bar. */
  ICON: 32,
  GAP: 14,
} as const;

/** Distance from the container's left edge to the start of the track. */
export const MAC_SLIDER_LEAD = MAC_SLIDER.PAD + MAC_SLIDER.ICON + MAC_SLIDER.GAP;

/** Total width of the container for a given track width. */
export function macSliderWidth(trackW: number): number {
  return trackW + 2 * MAC_SLIDER_LEAD;
}

export interface MacSliderGeometry {
  /** Left edge of the thumb within the track. */
  thumbX: number;
  /** x where the filled (blue) line ends and the empty (grey) one begins: the thumb centre. */
  split: number;
  filledW: number;
  emptyX: number;
  emptyW: number;
}

/**
 * Where everything sits inside a track of width `trackW` for a volume `fill`
 * in 0-1. The thumb tracks the finger 1:1 (centre at fill * trackW) except at
 * the ends, where it stops with its edge on the track end. This is the same
 * mapping the plain slider uses, so the long-press-and-drag maths elsewhere
 * (which assumes TRACK_W / ANCHOR_TRACK_W of finger travel for the full range)
 * stays consistent. All values are whole pixels: the native renderer builds
 * rounded-rect paths straight from these, and fractional edges can clip.
 */
export function macSliderGeometry(fill: number, trackW: number): MacSliderGeometry {
  const f = Number.isFinite(fill) ? Math.max(0, Math.min(1, fill)) : 0;
  const maxX = Math.max(0, trackW - MAC_SLIDER.THUMB_W);
  const thumbX = Math.round(Math.max(0, Math.min(maxX, f * trackW - MAC_SLIDER.THUMB_W / 2)));
  const split = thumbX + MAC_SLIDER.THUMB_W / 2;
  return {
    thumbX,
    split,
    filledW: Math.max(0, Math.min(trackW, split)),
    emptyX: Math.min(trackW, split),
    emptyW: Math.max(0, trackW - Math.min(trackW, split)),
  };
}
