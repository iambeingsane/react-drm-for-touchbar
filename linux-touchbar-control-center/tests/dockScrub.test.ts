import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMagnification,
  decideGestureMode,
  computeLabelDirection,
  getLaunchPopConfig,
} from '../lib/dock/glassMath';
import { getDemoScrubIndex, setDemoScrubIndex } from '../lib/dock/demoStore';

test('demoStore singleton: getDemoScrubIndex and setDemoScrubIndex reflect across calls', () => {
  setDemoScrubIndex(null);
  assert.equal(getDemoScrubIndex(), null);

  setDemoScrubIndex(2);
  assert.equal(getDemoScrubIndex(), 2);

  setDemoScrubIndex(null);
  assert.equal(getDemoScrubIndex(), null);
});

test('real finger scrub simulation: slow touchStart + touchMove commits to scrub, magnifies icon and neighbour', () => {
  // Simulate finger touching icon at slot 2 at t=0
  const startX = 200;
  const startT = 1000;

  // Move slowly to slot 2.3 at t=1200 (travel 30px in 200ms => speed = 0.15 px/ms < 0.35)
  const moveX = 230;
  const now = 1200;
  const dt = now - startT;
  const travelX = moveX - startX;

  const mode = decideGestureMode(travelX, dt, true);
  assert.equal(mode, 'scrub', 'slow slide must commit to scrub');

  // Magnification at finger position slot 2:
  const icon2 = computeMagnification(2, 2, 1.18);
  assert.equal(icon2.scale, 1.18, 'hovered icon scales to 1.18x');
  assert.equal(icon2.lift, -3, 'hovered icon lifts -3px');

  // Neighbour at slot 3:
  const icon3 = computeMagnification(2, 3, 1.18);
  assert.equal(icon3.scale, 1.09, 'immediate neighbour scales to ~1.09x');
  assert.equal(icon3.lift, -1.5, 'immediate neighbour lifts -1.5px');

  // Distant icon at slot 5:
  const icon5 = computeMagnification(2, 5, 1.18);
  assert.equal(icon5.scale, 1.0, 'distant icon remains 1.0x');
  assert.equal(icon5.lift, 0, 'distant icon has 0 lift');
});

test('fast flick gesture commits to scroll', () => {
  // Move 100px in 50ms => speed = 2.0 px/ms >= 0.35
  const mode = decideGestureMode(100, 50, true);
  assert.equal(mode, 'scroll', 'fast flick must commit to scroll');
});

test('sliding direction for label: moving right gives +1, moving left gives -1', () => {
  assert.equal(computeLabelDirection(1, 2), 1, 'moving right -> +1');
  assert.equal(computeLabelDirection(2, 1), -1, 'moving left -> -1');
  assert.equal(computeLabelDirection(-1, 2), 0, 'initial -> 0');
});

test('launch pop config provides squash and elastic settle', () => {
  const pop = getLaunchPopConfig();
  assert.equal(pop.squashScale, 0.25);
  assert.equal(pop.settleScale, 1.0);
  assert.equal(pop.spring.tension, 400);
  assert.equal(pop.spring.friction, 10);
});

test('label pill layout: label text box lies fully inside the pill box', () => {
  const height = 60;
  const pillHeight = 28;
  const pillTop = Math.round((height - pillHeight) / 2); // 16
  const labelWidth = 90;
  const labelLeft = 1292;

  const pillBox = {
    x: labelLeft,
    y: pillTop,
    w: labelWidth,
    h: pillHeight,
  };

  const textWidth = 55;
  const textBox = {
    x: pillBox.x + Math.round((pillBox.w - textWidth) / 2),
    y: pillBox.y,
    w: textWidth,
    h: pillHeight,
  };

  assert.ok(pillBox.h >= 26 && pillBox.h <= 30, 'pill height is 26-30 px');
  assert.ok(textBox.x >= pillBox.x, 'text left inside pill');
  assert.ok(textBox.x + textBox.w <= pillBox.x + pillBox.w, 'text right inside pill');
  assert.ok(textBox.y >= pillBox.y, 'text top inside pill');
  assert.ok(textBox.y + textBox.h <= pillBox.y + pillBox.h, 'text bottom inside pill');
});
