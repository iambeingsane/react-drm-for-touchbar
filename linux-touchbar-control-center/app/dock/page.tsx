import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Box, Svg, Text, motion, Button } from 'react-drm';
import { BackButton } from '@/components/BackButton';
import { GlassSurface } from '@/components/GlassButton';
import { useActiveWindow } from '@/lib/hooks/useActiveWindow';
import { launch } from '@/lib/services/launch';
import { getInstalledApps } from '@/lib/services/apps';
import { DOCK } from '@/lib/utils/configLoader';
import type { LayerConfig } from '@/lib/routes/loadRoutes';
import { buildDockItems, computeWindowRange, type DockItem } from '@/lib/services/dockApps';
import { useHScroll } from '@/lib/hooks/useHScroll';
import { useDockConfig } from '@/lib/services/dockStore';
import {
  computeMagnification,
  decideGestureMode,
  computeLabelDirection,
  getLaunchPopConfig,
} from '@/lib/dock/glassMath';
import { useDemoScrubIndex } from '@/lib/dock/demoStore';

/** Does the focused window class belong to this dock item? Drives the dot. */
function isRunning(item: DockItem, activeClass: string): boolean {
  if (!item.matchClass?.length) return false;
  const cls = activeClass.toLowerCase();
  return item.matchClass.some(m => cls.includes(m.toLowerCase()));
}

// Low friction bounce for classic dock press
const BOUNCE = { tension: 600, friction: 8 };
// Elastic launch pop for glass dock
const POP_SPRING = { tension: 400, friction: 10 };
// Continuous breathing pulse for running/focused apps
const PULSE: import('react-drm').MotionTransition = { duration: 1100, repeat: Infinity, repeatType: 'reverse' };

interface DockIconProps {
  item: DockItem;
  running: boolean;
  pressed: boolean;
  slot: number;
  iconSize: number;
  lift: number;
  indicator: typeof DOCK.indicator;
  indicatorBottom: number;
  scale?: number;
  scrubLift?: number;
  popping?: boolean;
}

/** One dock slot. Every effect here is its own motion.Box animate target
 *  keyed off pressed / running / scrub / pop. */
function DockIcon({
  item,
  running,
  pressed,
  slot,
  iconSize,
  lift,
  indicator,
  indicatorBottom,
  scale = 1.0,
  scrubLift = 0,
  popping = false,
}: DockIconProps) {
  const currentSize = Math.round(iconSize * (popping ? 0.25 : (pressed ? 0.95 : scale)));
  const glowSize = pressed ? slot : Math.round(0.55 * slot);
  const pillW = pressed ? indicator.size + 12 : indicator.size;
  const pillColor = pressed ? 'rgba(125, 211, 252, 0.9)' : 'rgba(125, 211, 252, 0)';

  return (
    <Box style={{ width: slot, height: slot, alignItems: 'center', justifyContent: 'center' }}>
      <Box
        style={{
          width: slot,
          height: slot,
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 4,
          borderRadius: 14,
          overflow: 'visible',
          position: 'relative',
        }}
      >
        {/* Running app: soft halo that breathes behind the icon */}
        {running && (
          <motion.Box
            style={{ position: 'absolute' }}
            initial={{ height: Math.round(0.7 * slot), top: Math.round((slot - 0.7 * slot) / 2), borderRadius: Math.round(0.7 * slot / 2) }}
            animate={{ height: Math.round(0.95 * slot), top: Math.round((slot - 0.95 * slot) / 2), borderRadius: Math.round(0.95 * slot / 2) }}
            transition={PULSE}
          />
        )}

        {/* Glow that springs open behind the icon on press */}
        <motion.Box
          style={{ position: 'absolute' }}
          animate={{ height: glowSize, top: Math.round((slot - glowSize) / 2), borderRadius: Math.round(glowSize / 2) }}
          transition={BOUNCE}
        />

        {/* Icon bounce & magnification */}
        <motion.Box
          id={`dock.icon.${item.id}`}
          style={{ position: 'relative', width: currentSize, height: currentSize, alignItems: 'center', justifyContent: 'center' }}
          animate={{
            top: pressed ? -lift : scrubLift,
            width: currentSize,
            height: currentSize,
          }}
          transition={popping ? POP_SPRING : BOUNCE}
        >
          {item.iconSrc ? (
            <Svg src={item.iconSrc} width={currentSize} height={currentSize} style={{ width: currentSize, height: currentSize }} />
          ) : item.icon ? (
            <item.icon size={currentSize} color={item.color} />
          ) : (
            <Box
              style={{
                width: currentSize,
                height: currentSize,
                borderRadius: Math.max(6, Math.round(currentSize / 4)),
                backgroundColor: '#2563eb',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text color="#ffffff" fontSize={Math.round(currentSize * 0.45)} fontFamily="IosevkaTerm Nerd Font">
                {item.name ? item.name.charAt(0).toUpperCase() : '?'}
              </Text>
            </Box>
          )}
        </motion.Box>

        {/* Focused-app dot / pill */}
        {running ? (
          <motion.Box
            style={{ position: 'absolute', bottom: indicatorBottom, borderRadius: indicator.size / 2 }}
            initial={{ width: pillW, height: indicator.size, left: Math.round((slot - pillW) / 2), color: 'rgba(125, 211, 252, 0.55)' }}
            animate={{ width: pillW, height: indicator.size, left: Math.round((slot - pillW) / 2), color: 'rgba(125, 211, 252, 1)' }}
            transition={PULSE}
          />
        ) : (
          <motion.Box
            style={{ position: 'absolute', bottom: indicatorBottom, height: indicator.size, borderRadius: indicator.size / 2 }}
            animate={{ width: pillW, left: Math.round((slot - pillW) / 2), color: pillColor }}
            transition={BOUNCE}
          />
        )}
      </Box>
    </Box>
  );
}

export const layerConfig: LayerConfig = {
  leaving:  { outAnim: 'slide-down' },
  entering: { inAnim:  'slide-up' },
};

export default function DockLayer({ width, height }: { width: number; height: number }) {
  const { class: activeClass } = useActiveWindow();
  const { apps: defaultApps, panel, indicator, lift, slot: configSlot } = DOCK;
  const dockConfig = useDockConfig();

  const isGlass = dockConfig.style === 'glass';
  const gap = dockConfig.gap;
  const iconSize = dockConfig.iconSize;
  const slot = Math.max(configSlot, iconSize + 8);

  const [pressedIndex, setPressedIndex] = useState(-1);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null);
  const [prevScrubIndex, setPrevScrubIndex] = useState<number>(-1);
  const [poppingIndex, setPoppingIndex] = useState<number | null>(null);
  const popTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const demoScrub = useDemoScrubIndex();
  const effectiveScrub = demoScrub !== null ? demoScrub : scrubIndex;

  const touchState = useRef<{ startX: number; startY: number; startT: number; committed: 'scroll' | 'scrub' | null }>({
    startX: 0,
    startY: 0,
    startT: 0,
    committed: null,
  });

  const items = useMemo(
    () => buildDockItems(dockConfig.apps, getInstalledApps(), dockConfig.showAll, defaultApps),
    [dockConfig.apps, dockConfig.showAll, defaultApps],
  );

  const DIVIDER_WIDTH = 12;
  const positions = useMemo(() => {
    let cur = 0;
    const list: { left: number; width: number }[] = [];
    for (const item of items) {
      const w = item.kind === 'divider' ? DIVIDER_WIDTH : slot;
      list.push({ left: cur, width: w });
      cur += w + gap;
    }
    return { list, totalWidth: cur > 0 ? cur - gap : 0 };
  }, [items, slot, gap]);

  const BACK_GUTTER = 60;
  const dockViewportWidth = Math.max(0, width - BACK_GUTTER - 16);
  const isNarrow = positions.totalWidth <= dockViewportWidth;
  const centeredOffset = isNarrow ? Math.round((dockViewportWidth - positions.totalWidth) / 2) : 0;

  const hitTest = (localX: number): number => {
    const targetX = isNarrow ? (localX - centeredOffset) : (localX + scroll.scrollRef.current);
    for (let i = 0; i < positions.list.length; i++) {
      const pos = positions.list[i];
      if (targetX >= pos.left && targetX <= pos.left + pos.width) {
        return items[i].kind === 'divider' ? -1 : i;
      }
    }
    return -1;
  };

  const scroll = useHScroll({
    contentWidth: isNarrow ? dockViewportWidth : positions.totalWidth,
    viewportWidth: dockViewportWidth,
  });

  const onTouchStart = (x: number, y: number) => {
    scroll.onTouchStart(x, y);
    const localX = x - BACK_GUTTER;
    const idx = hitTest(localX);
    setPressedIndex(idx);
    touchState.current = { startX: x, startY: y, startT: Date.now(), committed: null };

    if (isGlass) {
      setScrubIndex(idx >= 0 ? idx : null);
      setPrevScrubIndex(-1);
    }
  };

  const onTouchMove = (x: number, y: number) => {
    const ts = touchState.current;
    const dx = x - ts.startX;
    const dy = y - ts.startY;
    const dt = Date.now() - ts.startT;

    if (!ts.committed && Math.hypot(dx, dy) > 12) {
      if (Math.abs(dy) > Math.abs(dx)) {
        ts.committed = null;
        setPressedIndex(-1);
        setScrubIndex(null);
        return;
      }
      ts.committed = decideGestureMode(dx, dt, !isNarrow);
    }

    if (ts.committed === 'scroll') {
      setPressedIndex(-1);
      setScrubIndex(null);
      scroll.onTouchMove(x, y);
      return;
    }

    if (isGlass) {
      const localX = x - BACK_GUTTER;
      const idx = hitTest(localX);
      if (idx !== scrubIndex) {
        setPrevScrubIndex(scrubIndex ?? -1);
        setScrubIndex(idx >= 0 ? idx : null);
      }
    } else {
      scroll.onTouchMove(x, y);
      setPressedIndex(-1);
    }
  };

  const onTouchEnd = (x: number, y: number) => {
    const ts = touchState.current;
    const dx = x - ts.startX;
    const dy = y - ts.startY;
    const moved = Math.hypot(dx, dy);

    if (ts.committed === 'scroll') {
      scroll.onTouchEnd(x, y);
    } else if (isGlass && scrubIndex !== null && scrubIndex >= 0) {
      const targetIdx = scrubIndex;
      setPoppingIndex(targetIdx);
      if (popTimerRef.current) clearTimeout(popTimerRef.current);
      popTimerRef.current = setTimeout(() => setPoppingIndex(null), 700);

      const app = items[targetIdx];
      if (app && app.kind !== 'divider') {
        launch(app.command, app.args ?? []);
      }
    } else if (moved <= 10) {
      const localX = x - BACK_GUTTER;
      const idx = hitTest(localX);
      if (idx >= 0) {
        if (isGlass) {
          setPoppingIndex(idx);
          if (popTimerRef.current) clearTimeout(popTimerRef.current);
          popTimerRef.current = setTimeout(() => setPoppingIndex(null), 700);
        } else {
          setPressedIndex(idx);
          setTimeout(() => setPressedIndex(-1), 250);
        }
        const app = items[idx];
        launch(app.command, app.args ?? []);
      }
    }

    setPressedIndex(-1);
    setScrubIndex(null);
    touchState.current.committed = null;
  };

  const indicatorBottom = (slot - height) / 2 + panel.padY;
  const windowRange = computeWindowRange(positions.list, scroll.scrollX, dockViewportWidth, 160);

  const panelWidth = isNarrow ? positions.totalWidth + panel.padX * 2 : dockViewportWidth;
  const panelLeft = isNarrow ? BACK_GUTTER + centeredOffset - panel.padX : BACK_GUTTER;

  const hoveredApp = effectiveScrub !== null && effectiveScrub >= 0 && effectiveScrub < items.length ? items[effectiveScrub] : null;
  const showLabel = isGlass && dockConfig.labels && hoveredApp && hoveredApp.kind !== 'divider';
  const slideDirection = computeLabelDirection(prevScrubIndex, effectiveScrub ?? -1);

  // Position label pill safely next to the dock panel
  const labelWidth = hoveredApp ? Math.max(90, Math.min(180, (hoveredApp.name.length * 8) + 24)) : 100;
  let labelLeft = panelLeft + panelWidth + 14;
  if (labelLeft + labelWidth > width - 10) {
    labelLeft = Math.max(10, panelLeft - labelWidth - 14);
  }

  return (
    <Box style={{ width, height, position: 'relative', overflow: 'hidden' }}>
      {/* Back to the main split layer */}
      <Box style={{ position: 'absolute', left: 6, top: 0, height, alignItems: 'center', zIndex: 10 }}>
        <BackButton to="splitted" animation="slide-down" />
      </Box>

      {/* Dock panel container */}
      <Box
        style={{
          position: 'absolute',
          left: panelLeft,
          top: 0,
          width: panelWidth,
          height,
          backgroundColor: isGlass ? 'transparent' : panel.color,
          borderRadius: panel.radius,
          overflow: 'visible',
        }}
      >
        {isGlass && <GlassSurface tint="#9489e6" />}

        {/* Scroll / Touch surface */}
        <Button
          width={panelWidth}
          height={height}
          color="transparent"
          activeColor="transparent"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          style={{ position: 'relative', overflow: 'visible', backgroundColor: 'transparent' }}
        >
          {windowRange.start <= windowRange.end &&
            items.slice(windowRange.start, windowRange.end + 1).map((item, k) => {
              const i = windowRange.start + k;
              const pos = positions.list[i];
              const itemLeft = isNarrow
                ? (panel.padX + pos.left)
                : (pos.left - scroll.scrollX);

              if (item.kind === 'divider') {
                return (
                  <Box
                    key={item.id}
                    style={{
                      position: 'absolute',
                      left: itemLeft + Math.round((DIVIDER_WIDTH - 2) / 2),
                      top: Math.round((height - 28) / 2),
                      width: 2,
                      height: 28,
                      backgroundColor: isGlass ? 'rgba(255, 255, 255, 0.28)' : 'rgba(255, 255, 255, 0.22)',
                      borderRadius: 1,
                    }}
                  />
                );
              }

              const mag = isGlass && effectiveScrub !== null
                ? computeMagnification(effectiveScrub, i, dockConfig.magnify)
                : { scale: 1.0, lift: 0 };

              return (
                <Box
                  key={item.id}
                  style={{
                    position: 'absolute',
                    left: itemLeft,
                    top: Math.round((height - slot) / 2),
                    width: slot,
                    height: slot,
                  }}
                >
                  <DockIcon
                    item={item}
                    running={isRunning(item, activeClass)}
                    pressed={pressedIndex === i}
                    slot={slot}
                    iconSize={iconSize}
                    lift={lift}
                    indicator={indicator}
                    indicatorBottom={indicatorBottom}
                    scale={mag.scale}
                    scrubLift={mag.lift}
                    popping={poppingIndex === i}
                  />
                </Box>
              );
            })}

          {/* Left overscroll hint */}
          {!isNarrow && scroll.scrollX > 5 && (
            <Box
              style={{
                position: 'absolute',
                left: 4,
                top: Math.round((height - 24) / 2),
                width: 4,
                height: 24,
                backgroundColor: 'rgba(255, 255, 255, 0.25)',
                borderRadius: 2,
              }}
            />
          )}

          {/* Right overscroll hint */}
          {!isNarrow && scroll.scrollX < scroll.maxScroll - 5 && (
            <Box
              style={{
                position: 'absolute',
                right: 4,
                top: Math.round((height - 24) / 2),
                width: 4,
                height: 24,
                backgroundColor: 'rgba(255, 255, 255, 0.25)',
                borderRadius: 2,
              }}
            />
          )}
        </Button>
      </Box>

      {/* In-bar sliding title label pill */}
      {showLabel && hoveredApp && (
        <Box
          id="dock.label"
          style={{
            position: 'absolute',
            left: labelLeft,
            top: Math.round((height - 28) / 2),
            width: labelWidth,
            height: 28,
            paddingHorizontal: 12,
            backgroundColor: '#18181b',
            borderWidth: 1,
            borderColor: 'rgba(255, 255, 255, 0.35)',
            borderRadius: 14,
            alignItems: 'center',
            justifyContent: 'center',
            shadowColor: '#000000',
            shadowOpacity: 0.35,
            shadowRadius: 4,
            overflow: 'visible',
          }}
        >
          <motion.Box
            key={hoveredApp.id}
            animateOnMount
            initial={{ x: slideDirection * 35, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={{ duration: 240 }}
            style={{
              width: labelWidth,
              height: 28,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Box id="dock.label.text" style={{ height: 28, alignItems: 'center', justifyContent: 'center' }}>
              <Text
                color="#ffffff"
                fontSize={13}
                style={{ lineHeight: 28 }}
                fontFamily="IosevkaTerm Nerd Font"
              >
                {hoveredApp.name}
              </Text>
            </Box>
          </motion.Box>
        </Box>
      )}
    </Box>
  );
}
