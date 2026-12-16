import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RIGHT_BUILT_IN } from '../lib/utils/layoutSchema';
import { layoutFromConfig, resolveOrder } from '../lib/utils/layoutModel';

test('the eye button is registered in the right-cluster vocabulary', () => {
  assert.ok(RIGHT_BUILT_IN.includes('eye'), 'RIGHT_BUILT_IN has eye');
});

test('an old config without eye still loads, eye appended at render time', () => {
  const layout = layoutFromConfig({ rightButtons: ['snake', 'back'] }, {});
  // layoutFromConfig stores the configured order verbatim (old configs load
  // unchanged); the render-time resolveOrder appends missing built-ins —
  // that is where eye appears.
  assert.deepEqual(layout.rightButtons, ['snake', 'back']);
  const renderOrder = resolveOrder(layout.rightButtons, [...RIGHT_BUILT_IN], new Set(layout.hidden));
  assert.deepEqual(renderOrder, ['snake', 'back', 'volume', 'brightness', 'linux', 'playpause', 'screenshot', 'eye']);
});

test('a config that explicitly orders eye is respected', () => {
  const layout = layoutFromConfig({ rightButtons: ['eye', 'back'] }, {});
  assert.equal(layout.rightButtons[0], 'eye');
});

test('resolveOrder drops unknown ids and keeps every built-in', () => {
  const order = resolveOrder(['eye', 'nonsense'], [...RIGHT_BUILT_IN], new Set());
  assert.equal(order.includes('nonsense'), false);
  for (const key of RIGHT_BUILT_IN) assert.ok(order.includes(key), key);
});
