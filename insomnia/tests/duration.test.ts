import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDuration, formatRemaining, SECOND, MINUTE, HOUR, DAY } from '../src/duration';

test('duration parse table', () => {
  const cases: Array<[string, number | null]> = [
    ['30m', 30 * MINUTE],
    ['2h', 2 * HOUR],
    ['1h30m', HOUR + 30 * MINUTE],
    ['1d', DAY],
    ['1d2h3m4s', DAY + 2 * HOUR + 3 * MINUTE + 4 * SECOND],
    ['forever', null],
  ];
  for (const [input, expected] of cases) {
    assert.equal(parseDuration(input), expected, `parseDuration(${JSON.stringify(input)})`);
  }
});

test('duration rejects everything that is not <n><unit> combos or forever', () => {
  const bad = ['', '   ', '30', 'abc', '-5m', '1.5h', 'm', '0m', '1h 30m', '2H', '1m30', 'forever30'];
  for (const input of bad) {
    assert.throws(() => parseDuration(input), `expected rejection of ${JSON.stringify(input)}`);
  }
});

test('formatRemaining renders H:MM:SS', () => {
  const cases: Array<[number, string]> = [
    [0, '0:00:00'],
    [5, '0:00:05'],
    [59, '0:00:59'],
    [60, '0:01:00'],
    [7170, '1:59:30'],
    [3600, '1:00:00'],
    [DAY / SECOND, '24:00:00'],
  ];
  for (const [sec, expected] of cases) {
    assert.equal(formatRemaining(sec), expected, `formatRemaining(${sec})`);
  }
});
