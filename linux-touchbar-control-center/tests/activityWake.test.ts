import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createActivityGate } from '../../src/renderer/activityGate';
import { TouchRegistry } from '../../src/input/touch-registry';
import type { BoxNode, RootContainer } from '../../src/scene/types';

function countingGate() {
  let wakes = 0;
  const gate = createActivityGate(() => { wakes += 1; });
  return { gate, wakes: () => wakes };
}

test('gate: key/pointer activity wakes only while enabled', () => {
  const { gate, wakes } = countingGate();
  gate.activity();
  assert.equal(wakes(), 1, 'enabled by default');
  gate.setEnabled(false);
  gate.activity();
  gate.activity();
  assert.equal(wakes(), 1, 'Bar off: keyboard/pointer activity is ignored');
  gate.touchMove();
  gate.touchEnd();
  assert.equal(wakes(), 1, 'touch drags on the black screen do not wake either');
});

test('gate: a touch that lands on a registered target (the eye) wakes even when disabled', () => {
  const { gate, wakes } = countingGate();
  gate.setEnabled(false);
  gate.touchStart(10, 10, false); // empty black area
  assert.equal(wakes(), 1 - 1, 'no target, no wake');
  gate.touchStart(10, 10, true); // the eye button
  assert.equal(wakes(), 1, 'the tap that exits Bar off wakes the bar');
});

test('gate: re-enabling wakes once (restores the active backlight level)', () => {
  const { gate, wakes } = countingGate();
  gate.setEnabled(false);
  wakes(); // discard
  gate.setEnabled(true);
  assert.equal(wakes(), 1, 'the exit-from-Bar-off wake');
});

test('TouchRegistry.hasHit: true only where a gesture region sits', () => {
  const layer = { type: 'box', color: '#000', children: [], x: 0, y: 0, width: 0, height: 0 } as BoxNode;
  const root: RootContainer = { type: 'root', children: [layer], width: 400, height: 40 };
  const registry = new TouchRegistry(() => root);
  registry.registerGesture(Symbol(), {
    x: 0, y: 0, width: 0, height: 0, node: layer,
    getBounds: () => ({ x: 80, y: 80, width: 120, height: 40 }),
  });
  assert.equal(registry.hasHit(100, 95), true, 'inside the eye button');
  assert.equal(registry.hasHit(10, 10), false, 'empty black area');
});

test('TouchRegistry.hasHit: pixel shift is undone before the lookup', () => {
  const layer = { type: 'box', color: '#000', children: [], x: 0, y: 0, width: 0, height: 0 } as BoxNode;
  const root: RootContainer = { type: 'root', children: [layer], width: 400, height: 40 };
  const registry = new TouchRegistry(() => root);
  registry.registerGesture(Symbol(), {
    x: 0, y: 0, width: 0, height: 0, node: layer,
    getBounds: () => ({ x: 80, y: 80, width: 120, height: 40 }),
  });
  (registry as any).shiftX = 11;
  (registry as any).shiftY = 2;
  // The button sits at (80,80) unshifted; on screen it is shifted by (11,2),
  // so the display-space point (91,82) lands on it.
  assert.equal(registry.hasHit(91, 82), true, 'shift-adjusted hit');
  assert.equal(registry.hasHit(80, 80), false, 'the unshifted coordinate is now empty space');
});
