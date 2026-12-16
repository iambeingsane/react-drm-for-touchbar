import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, type SafetyConfig } from '../src/rules';

const CFG: SafetyConfig = { lowPowerBelow: 40, endBelow: 10, hotC: 90, criticalC: 97 };
const BAT = (percent: number) => ({ batteryPercent: percent, onAC: false, tempC: 45 });
const AC = (percent: number) => ({ batteryPercent: percent, onAC: true, tempC: 45 });

test('battery below lowPowerBelow enters power save, with hysteresis on the way out', () => {
  assert.deepEqual(evaluate(BAT(39), CFG, { powerSaveActive: false }), { end: null, powerSaveChange: 'enter' });
  assert.deepEqual(evaluate(BAT(41), CFG, { powerSaveActive: false }), { end: null, powerSaveChange: null });
  // active: no flapping across 39/41/44/46 %
  assert.deepEqual(evaluate(BAT(39), CFG, { powerSaveActive: true }), { end: null, powerSaveChange: null }, 'still below — stay');
  assert.deepEqual(evaluate(BAT(41), CFG, { powerSaveActive: true }), { end: null, powerSaveChange: null }, '< threshold+5 — stay');
  assert.deepEqual(evaluate(BAT(44), CFG, { powerSaveActive: true }), { end: null, powerSaveChange: null }, '< threshold+5 — stay');
  assert.deepEqual(evaluate(BAT(46), CFG, { powerSaveActive: true }), { end: null, powerSaveChange: 'exit' }, '≥ threshold+5 — leave');
});

test('heat rules: enter at hotC, leave only at hotC − 5, never flap between', () => {
  assert.deepEqual(evaluate({ batteryPercent: 100, onAC: true, tempC: 89 }, CFG, { powerSaveActive: false }), { end: null, powerSaveChange: null });
  assert.deepEqual(evaluate({ batteryPercent: 100, onAC: true, tempC: 90 }, CFG, { powerSaveActive: false }), { end: null, powerSaveChange: 'enter' });
  assert.deepEqual(evaluate({ batteryPercent: 100, onAC: true, tempC: 88 }, CFG, { powerSaveActive: true }), { end: null, powerSaveChange: null }, 'still ≥ hotC−5 — stay');
  assert.deepEqual(evaluate({ batteryPercent: 100, onAC: true, tempC: 85 }, CFG, { powerSaveActive: true }), { end: null, powerSaveChange: 'exit' }, '≤ hotC−5 — leave');
  assert.deepEqual(evaluate({ batteryPercent: 46, onAC: false, tempC: 89 }, CFG, { powerSaveActive: true }), { end: null, powerSaveChange: null }, 'battery recovered but still hot — stay');
});

test('on AC the battery rules never fire (but heat rules always do)', () => {
  assert.deepEqual(evaluate(AC(5), CFG, { powerSaveActive: false }), { end: null, powerSaveChange: null }, '5 % on AC — no end, no power save');
  assert.deepEqual(evaluate(AC(0), CFG, { powerSaveActive: true }), { end: null, powerSaveChange: 'exit' }, 'plugged in — leave power save');
  assert.deepEqual(
    evaluate({ batteryPercent: 5, onAC: true, tempC: 97 }, CFG, { powerSaveActive: false }),
    { end: 'too-hot', powerSaveChange: null },
    'critical heat ends the session even on AC',
  );
});

test('critical thresholds end the session; battery-low wins a tie', () => {
  assert.deepEqual(evaluate(BAT(9), CFG, { powerSaveActive: false }), { end: 'battery-low', powerSaveChange: null });
  assert.deepEqual(evaluate(BAT(10), CFG, { powerSaveActive: false }), { end: null, powerSaveChange: 'enter' }, 'exactly endBelow does not end — but 10 % is still power-save territory');
  assert.deepEqual(evaluate({ batteryPercent: 100, onAC: false, tempC: 97 }, CFG, { powerSaveActive: false }), { end: 'too-hot', powerSaveChange: null });
  assert.deepEqual(
    evaluate({ batteryPercent: 5, onAC: false, tempC: 98 }, CFG, { powerSaveActive: false }),
    { end: 'battery-low', powerSaveChange: null },
  );
});

test('unreadable readings mean: that rule says nothing', () => {
  assert.deepEqual(
    evaluate({ batteryPercent: null, onAC: false, tempC: 45 }, CFG, { powerSaveActive: false }),
    { end: null, powerSaveChange: null },
    'no battery reading — battery rules skipped',
  );
  assert.deepEqual(
    evaluate({ batteryPercent: 20, onAC: false, tempC: null }, CFG, { powerSaveActive: false }),
    { end: null, powerSaveChange: 'enter' },
    'no temp reading — heat rules skipped, battery rule still applies',
  );
  assert.deepEqual(
    evaluate({ batteryPercent: null, onAC: false, tempC: null }, CFG, { powerSaveActive: true }),
    { end: null, powerSaveChange: 'exit' },
    'nothing bad is readable — leave power save',
  );
});

test('an end decision carries no power-save change — the restore path undoes it', () => {
  assert.deepEqual(
    evaluate({ batteryPercent: 20, onAC: false, tempC: 99 }, CFG, { powerSaveActive: true }),
    { end: 'too-hot', powerSaveChange: null },
  );
});
