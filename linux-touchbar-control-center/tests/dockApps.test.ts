import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDockItems, computeWindowRange } from '../lib/services/dockApps';
import {
  clamp,
  computeVelocity,
  decayVelocity,
  isTap,
  TAP_MAX_PX,
  MOM_MIN,
  MOM_FRICTION,
  MOM_STOP,
} from '../lib/hooks/useHScroll';
import type { DockApp } from '../config.blueprint';
import type { AppInfo } from '../lib/services/apps';

test('buildDockItems: pinned first in order, divider, then installed A-Z with duplicates removed', () => {
  const fakePinned: DockApp[] = [
    { id: 'firefox', label: 'Firefox', command: 'firefox', icon: (() => null) as any },
    { id: 'alacritty', label: 'Terminal', command: '/usr/bin/alacritty', icon: (() => null) as any },
  ];

  const fakeInstalled: AppInfo[] = [
    { id: 'alacritty.desktop', name: 'Alacritty', command: 'alacritty', args: [], iconSrc: '/icons/alacritty.svg' },
    { id: 'calculator.desktop', name: 'Calculator', command: 'gnome-calculator', args: [], iconSrc: '/icons/calc.svg' },
    { id: 'firefox.desktop', name: 'Firefox Web Browser', command: '/usr/bin/firefox', args: [], iconSrc: '/icons/firefox.svg' },
    { id: 'zenity.desktop', name: 'Zenity', command: 'zenity', args: [], iconSrc: null },
  ];

  const items = buildDockItems(fakePinned, fakeInstalled, () => null);

  // 1. Pinned first in order
  assert.equal(items[0].kind, 'pinned');
  assert.equal(items[0].id, 'firefox');
  assert.equal(items[1].kind, 'pinned');
  assert.equal(items[1].id, 'alacritty');

  // 2. Thin divider
  assert.equal(items[2].kind, 'divider');
  assert.equal(items[2].id, '__dock_divider__');

  // 3. Deduplicated installed apps (alacritty and firefox are omitted because they were pinned)
  assert.equal(items.length, 5); // 2 pinned + 1 divider + 2 installed (calculator, zenity)
  assert.equal(items[3].kind, 'app');
  assert.equal(items[3].id, 'calculator.desktop');
  assert.equal(items[3].name, 'Calculator');

  assert.equal(items[4].kind, 'app');
  assert.equal(items[4].id, 'zenity.desktop');
  assert.equal(items[4].name, 'Zenity');
});

test('scroll clamp: clamps offset strictly within bounds', () => {
  const maxScroll = 500;
  assert.equal(clamp(-50, 0, maxScroll), 0, 'negative offset clamps to 0');
  assert.equal(clamp(0, 0, maxScroll), 0);
  assert.equal(clamp(250, 0, maxScroll), 250);
  assert.equal(clamp(500, 0, maxScroll), 500);
  assert.equal(clamp(600, 0, maxScroll), 500, 'excess offset clamps to maxScroll');
});

test('momentum decay: applies friction and decays velocity toward stop threshold', () => {
  let vel = 10;
  vel = decayVelocity(vel);
  assert.ok(Math.abs(vel - 10 * MOM_FRICTION) < 0.001);

  // Verify decay steps reach MOM_STOP
  let steps = 0;
  while (Math.abs(vel) >= MOM_STOP && steps < 100) {
    vel = decayVelocity(vel);
    steps++;
  }
  assert.ok(Math.abs(vel) < MOM_STOP, 'velocity drops below MOM_STOP');
  assert.ok(steps > 0 && steps < 60);

  // Velocity below MOM_MIN is ignored
  const smallVel = computeVelocity(10, 10.01, 100, 90, 105);
  assert.ok(Math.abs(smallVel) < MOM_MIN, 'sub-minimum velocity is rejected');
});

test('tap-vs-drag decision: small travel is tap, large travel or vertical drag is not', () => {
  // Movement under TAP_MAX_PX with no axis or horizontal axis is a tap
  assert.equal(isTap(3, 4, null), true, 'hypot=5 <= 10 is a tap');
  assert.equal(isTap(TAP_MAX_PX, 0, 'h'), true, 'exact threshold is a tap');

  // Movement exceeding TAP_MAX_PX is a drag
  assert.equal(isTap(8, 8, 'h'), false, 'hypot=11.3 > 10 is a drag');

  // Vertical-dominant drag is never a tap
  assert.equal(isTap(2, 2, 'v'), false, 'vertical gesture is rejected as tap');
});

test('windowing range: computes visible indices plus buffer correctly', () => {
  // 10 items, each 50px wide with 10px gap => positions at 0, 60, 120, 180, 240, 300, 360, 420, 480, 540
  const positions = Array.from({ length: 10 }, (_, i) => ({
    left: i * 60,
    width: 50,
  }));

  // Empty positions
  assert.deepEqual(computeWindowRange([], 0, 1000), { start: 0, end: -1 });

  // Viewport 200px at scroll 0 with buffer 50px => range covers [-50, 250]
  // items: 0 (left 0), 1 (left 60), 2 (left 120), 3 (left 180), 4 (left 240)
  const range1 = computeWindowRange(positions, 0, 200, 50);
  assert.equal(range1.start, 0);
  assert.equal(range1.end, 4);

  // Scrolled to 300 with viewport 100, buffer 50 => range covers [250, 450]
  // item 4 (left 240, right 290 >= 250) up to item 7 (left 420 <= 450)
  const range2 = computeWindowRange(positions, 300, 100, 50);
  assert.equal(range2.start, 4);
  assert.equal(range2.end, 7);
});
