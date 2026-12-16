import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMagnification,
  decideGestureMode,
  computeLabelDirection,
  getLaunchPopConfig,
} from '../lib/dock/glassMath';

test('computeMagnification: cosine falloff over ±1.5 slots', () => {
  // 1. Directly under finger (d=0)
  const center = computeMagnification(2, 2, 1.18);
  assert.equal(center.scale, 1.18);
  assert.equal(center.lift, -3);

  // 2. Immediate neighbour (d=1) -> cos(pi/3) = 0.5 -> 1.0 + 0.18*0.5 = 1.09
  const neighbour = computeMagnification(2, 3, 1.18);
  assert.equal(neighbour.scale, 1.09);
  assert.equal(neighbour.lift, -1.5);

  // 3. At boundary (d=1.5) -> cos(pi/2) = 0 -> 1.0
  const boundary = computeMagnification(2, 3.5, 1.18);
  assert.equal(boundary.scale, 1.0);
  assert.equal(boundary.lift, 0);

  // 4. Past boundary (d > 1.5) -> unmagnified
  const distant = computeMagnification(2, 4.5, 1.18);
  assert.equal(distant.scale, 1.0);
  assert.equal(distant.lift, 0);
});

test('decideGestureMode: fast motion scrolls, slow slide scrubs, narrow dock always scrubs', () => {
  // If dock is narrow and cannot scroll, all gestures scrub
  assert.equal(decideGestureMode(100, 100, false), 'scrub');

  // Fast drag on scrollable dock: 50px in 50ms = 1.0 px/ms > 0.35 -> scroll
  assert.equal(decideGestureMode(50, 50, true), 'scroll');

  // Slow press-and-slide on scrollable dock: 30px in 300ms = 0.1 px/ms < 0.35 -> scrub
  assert.equal(decideGestureMode(30, 300, true), 'scrub');
});

test('computeLabelDirection: identifies slide direction from hover transitions', () => {
  assert.equal(computeLabelDirection(1, 2), 1, 'moving right -> +1');
  assert.equal(computeLabelDirection(3, 2), -1, 'moving left -> -1');
  assert.equal(computeLabelDirection(2, 2), 0, 'same item -> 0');
  assert.equal(computeLabelDirection(-1, 2), 0, 'initial entry -> 0');
});

test('getLaunchPopConfig: squashes then returns target 1.0', () => {
  const cfg = getLaunchPopConfig();
  assert.equal(cfg.squashScale, 0.25);
  assert.equal(cfg.settleScale, 1.0);
  assert.ok(cfg.spring.tension > 0);
  assert.ok(cfg.spring.friction > 0);
});
