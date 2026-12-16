import React, { useEffect, useMemo, useState, useRef, useContext } from 'react';
import type { LayerConfig } from '@/lib/routes/loadRoutes';

export const layerConfig: LayerConfig = { animation: 'fade' };
import { Box, Button, Text, Svg, LayoutContext, animated, useSpringValue } from 'react-drm';
import { GlassButton, GlassButtonGroup } from '@/components/GlassButton';
import { glassSpring, saturate } from '@/components/glassMotion';
import type { BoxNode } from 'react-drm';
import {
  MdSkipPrevious, MdPlayArrow, MdPause, MdSkipNext,
} from 'react-icons/md';
import { useMediaPlayers } from '@/lib/hooks/useMediaPlayers';
import { useAlbumArt } from '@/lib/hooks/useAlbumArt';
import { appIconSource } from 'react-drm';
import { FONT } from '@/components/launcher/theme';
import { SELECTED_THEME } from '@/lib/theme';

const ACCENT: Record<string, string> = {
  firefox: '#f97316',
  spotify: '#1db954',
  chrome:  '#4285f4',
};

// Non-brand fallback accent for unknown players.
const GENERIC_ACCENT = SELECTED_THEME.border;

// Build the vinyl record as one cached SVG: black disc, a few groove rings, the
// album art clipped to a circle (when present), a colored center label and the
// spindle hole. Rendered once per track; the spinning is done by rotating the
// wrapping Box, so this markup stays constant (and cached) frame to frame.
function buildVinylSvg(size: number, accent: string, artUri: string | null): string {
  const c       = size / 2;
  const rOuter  = size / 2;
  const rArt    = size * 0.42;
  const rLabel  = size * 0.17;
  const rHole   = Math.max(1.5, size * 0.035);
  const groove  = Math.max(1, size * 0.012);

  const grooves = [0.92, 0.80, 0.68, 0.56].map(f =>
    `<circle cx="${c}" cy="${c}" r="${(rOuter * f).toFixed(2)}" fill="none" stroke="#000" stroke-opacity="0.5" stroke-width="${groove.toFixed(2)}"/>`
  ).join('');

  const art = artUri
    ? `<clipPath id="art"><circle cx="${c}" cy="${c}" r="${rArt.toFixed(2)}"/></clipPath>` +
      `<image href="${artUri}" x="${(c - rArt).toFixed(2)}" y="${(c - rArt).toFixed(2)}" ` +
      `width="${(rArt * 2).toFixed(2)}" height="${(rArt * 2).toFixed(2)}" ` +
      `preserveAspectRatio="xMidYMid slice" clip-path="url(#art)"/>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<circle cx="${c}" cy="${c}" r="${rOuter.toFixed(2)}" fill="#0a0a0a"/>` +
    grooves +
    art +
    `<circle cx="${c}" cy="${c}" r="${rLabel.toFixed(2)}" fill="${accent}"/>` +
    `<circle cx="${c}" cy="${c}" r="${rHole.toFixed(2)}" fill="#0a0a0a"/>` +
    `</svg>`;
}

// Spinning vinyl. The disc is a static cached SVG; the rotation is a real Box
// transform (style.rotate, degrees) driven by a looping spring — only while the
// track is playing. Paused → the spring stops and the angle holds.
function Vinyl({ size, accent, artUrl, spinning }: { size: number; accent: string; artUrl: string; spinning: boolean }) {
  const artUri = useAlbumArt(artUrl || undefined);
  const spin   = useSpringValue(0);

  useEffect(() => {
    if (spinning) {
      const from = spin.get();
      // +360 per loop → seamless wrap (0° ≡ 360°); linear easing for constant speed.
      spin.start({ from, to: from + 360, loop: true, config: { duration: 4000, easing: (t: number) => t } });
    } else {
      spin.stop();
    }
    return () => { spin.stop(); };
  }, [spinning, spin]);

  const markup = useMemo(() => buildVinylSvg(size, accent, artUri), [size, accent, artUri]);

  return (
    <animated.Box style={{ width: size, height: size, rotate: spin }}>
      <Svg src={markup} width={size} height={size} />
    </animated.Box>
  );
}

type Player = ReturnType<typeof useMediaPlayers>['players'][number];

const selectionSpring = { ...glassSpring(14, 0.75), clamp: true };

// Freedesktop icon name per player, resolved to a renderable <Svg> path once
// (appIconSource memoises). Falls back to the album-art vinyl when not found.
const APP_ICON: Record<string, string> = {
  firefox: 'firefox',
  spotify: 'spotify',
  chrome: 'google-chrome',
};
function iconSrcFor(name: string): string | null {
  return appIconSource(APP_ICON[name] ?? name);
}

// One accordion item on a card background. Its width is a spring: it slides to
// `expandedW` when selected and back to `collapsedW` otherwise. Selected = full
// transport + vinyl + title/artist; collapsed = a square app-icon tile (tap to
// expand). overflow:hidden so the wider content clips smoothly while it grows.
function AccordionItem({ player, isSel, expandedW, collapsedW, height, onSelect }: {
  player: Player; isSel: boolean; expandedW: number; collapsedW: number; height: number; onSelect: () => void;
}) {
  const progress = useSpringValue(Number(isSel), { config: selectionSpring });
  const [expanded, setExpanded] = useState(isSel);
  useEffect(() => {
    progress.start({
      to: Number(isSel),
      onRest: ({ finished }) => { if (finished) setExpanded(isSel); },
    });
  }, [isSel, progress]);
  const w = progress.to(t => collapsedW + (expandedW - collapsedW) * t);
  const changing = isSel !== expanded;

  const color   = ACCENT[player.name] ?? GENERIC_ACCENT;
  const iconSz = 32;
  const vinylSz = Math.round(height * 0.75);
  const iconBox = Math.round(height * 0.66);
  const playing = player.state.status === 'Playing';
  const PlayIcon = playing ? MdPause : MdPlayArrow;
  const icon    = iconSrcFor(player.name);

  // Tap / drag anywhere on the bar to seek. Touch x is absolute, so map it
  // through the bar node's live layout box (same as Button hit-testing).
  const [dragUs, setDragUs] = useState<number | null>(null);
  const layoutCtx = useContext(LayoutContext);
  const barRef    = useRef<BoxNode | null>(null);

  const len      = player.state.length;
  const shownPos = dragUs ?? player.state.position; // show the drag preview while scrubbing
  const frac     = len > 0 ? Math.max(0, Math.min(1, shownPos / len)) : 0;
  const iconWidth = icon ? collapsedW : 0;
  const transportW = Math.min(360, Math.round((expandedW - iconWidth) * 0.48));
  const barW = expandedW - iconWidth - transportW - 8;
  const fillW = Math.round(barW * frac);

  const seekFrom = (tx: number, commit: boolean) => {
    const lb = barRef.current ? layoutCtx.current.get(barRef.current) : undefined;
    if (!lb || lb.w <= 0 || len <= 0) { if (commit) setDragUs(null); return; }
    const f = Math.max(0, Math.min(1, (tx - lb.x) / lb.w));
    if (commit) { player.seek(f * len); setDragUs(null); }
    else setDragUs(Math.round(f * len));
  };

  return (
    <animated.Box style={{ width: w, height, overflow: 'hidden', borderRadius: height / 2 }}>
      {(isSel || expanded) && (
        <animated.Box style={{ width: expandedW, height, paddingLeft: iconWidth, alignItems: 'center', gap: 8,
          opacity: progress.to(t => saturate(t * 3)) }}>
          <GlassButtonGroup tint={color} style={{ width: transportW, height }}>
            <GlassButton style={{ flex: 1 }} onClick={player.previous}>
              <MdSkipPrevious style={{ width: iconSz, height: iconSz }} fill="#f5f5f7" />
            </GlassButton>
            <GlassButton style={{ flex: 1 }} onClick={player.playPause}>
              <PlayIcon style={{ width: iconSz, height: iconSz }} fill="#f5f5f7" />
            </GlassButton>
            <GlassButton style={{ flex: 1 }} onClick={player.next}>
              <MdSkipNext style={{ width: iconSz, height: iconSz }} fill="#f5f5f7" />
            </GlassButton>
          </GlassButtonGroup>
          <GlassButton width={barW} height={height} tint={color}
            onTouchStart={tx => seekFrom(tx, false)}
            onTouchMove={tx => seekFrom(tx, false)}
            onTouchEnd={tx => seekFrom(tx, true)}
            onTouchCancel={() => setDragUs(null)}>
            <Box ref={barRef} style={{ width: barW, height, alignItems: 'center', overflow: 'hidden' }}>
              <Box style={{ position: 'absolute', left: 4, top: 4, width: barW - 8, height: height - 8,
                borderRadius: 24, overflow: 'hidden', zIndex: -1 }}>
                <Box style={{ width: Math.max(0, fillW - 4), height: height - 8, backgroundColor: color,
                  opacity: dragUs === null ? 0.28 : 0.52 }} />
              </Box>
              <Box style={{ marginLeft: 8, width: vinylSz, height: vinylSz }}>
                <Vinyl size={vinylSz} accent={color} artUrl={player.state.artUrl} spinning={playing} />
              </Box>
              <Box style={{ flex: 1, marginLeft: 10, marginRight: 20, flexDirection: 'column',
                justifyContent: 'center', overflow: 'hidden' }}>
                <Text style={{ color: '#f5f5f7', fontSize: 15 }} fontFamily={FONT}>{player.state.title || 'Unknown'}</Text>
                {player.state.artist && <Text style={{ color: '#c2d0e2', fontSize: 12 }} fontFamily={FONT}>{player.state.artist}</Text>}
              </Box>
            </Box>
          </GlassButton>
        </animated.Box>
      )}
      {(!isSel || !expanded) && (
        <animated.Box style={{ position: 'absolute', width: collapsedW, height,
          opacity: progress.to(t => saturate(1 - t * 3)) }}>
          <GlassButton width={collapsedW} height={height} tint={color} selected={playing} onClick={onSelect}>
            {!icon && <Vinyl size={vinylSz} accent={color} artUrl={player.state.artUrl} spinning={playing} />}
          </GlassButton>
        </animated.Box>
      )}
      {icon && (
        <Box style={{ position: 'absolute', width: collapsedW, height, alignItems: 'center', justifyContent: 'center' }}>
          <Svg src={icon} width={iconBox} height={iconBox} />
        </Box>
      )}
      {/* Hit-testing includes clipped children. Cover the full transport and
          seek range until the row has finished opening or closing. */}
      {changing && (
        <Button color="transparent" activeColor="transparent" style={{ position: 'absolute', width: expandedW, height }} />
      )}
    </animated.Box>
  );
}

export default function MediaMprisList({ width, height }: { width: number; height: number }) {
  const { players } = useMediaPlayers();

  // Track the selected player by its service id (stable across list changes).
  // If the selected player disappears we fall back to the first one — no stale
  // index can push anything off-screen.
  const [selectedService, setSelectedService] = useState<string | null>(null);

  if (players.length === 0) {
    return (
      <Box style={{ flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: 8 }}>
        <Text style={{ color: SELECTED_THEME.textSecondary, fontSize: 14 }} fontFamily={FONT}>
          No media players
        </Text>
      </Box>
    );
  }

  const selected   = players.find(p => p.service === selectedService) ?? players[0];
  const collapsedW = height; // square tile per collapsed player
  // The selected item takes whatever width the collapsed tiles leave behind.
  const gaps       = Math.max(0, players.length - 1) * 6;
  const expandedW  = Math.max(160, width - (players.length - 1) * collapsedW - gaps);

  return (
    <Box style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
      {players.map((player) => (
        <AccordionItem
          key={player.service}
          player={player}
          isSel={player.service === selected.service}
          expandedW={expandedW}
          collapsedW={collapsedW}
          height={height}
          onSelect={() => setSelectedService(player.service)}
        />
      ))}
    </Box>
  );
}
