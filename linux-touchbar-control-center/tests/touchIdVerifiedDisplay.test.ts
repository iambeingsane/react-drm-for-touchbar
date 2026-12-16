import assert from 'node:assert/strict';
import test from 'node:test';
import { DISPLAY_DWELL_MS, parseDisplaySnapshot, safeOwnerMode, TouchIdVerdictPresentation } from '../lib/services/touchIdVerifiedDisplay';

const ms = (n: number) => BigInt(n) * 1_000_000n;
const raw = (result: string, stamp = 1000, wall = 2000, extra = {}) => JSON.stringify({
  v: 1, result, seq_ns: String(ms(stamp)), wall_ms: wall, ...extra,
});

test('accept exact valid coarse snapshots and reject stale, future, unknown or verbose ones', () => {
  for (const result of ['match', 'no-match'] as const) {
    assert.deepEqual(parseDisplaySnapshot(raw(result), 2090, ms(1090)), { result, sequence: ms(1000) });
  }
  for (const value of [raw('verify-match'), raw('retry'), raw('match', 1000, 2000, { username: 'fixture' }),
      raw('match', 700), raw('match', 1000, 1000), raw('match', 1100),
      raw('no-match', 1000, 2200), '{broken']) {
    assert.equal(parseDisplaySnapshot(value, 2090, ms(1090)), null);
  }
});

test('reject non-root, open modes, links, non-regular or oversized snapshots', () => {
  const file = { uid: 0, mode: 0o600, size: 70, nlink: 1, isFile: () => true, isDirectory: () => false };
  assert.ok(safeOwnerMode(file, 'snapshot'));
  for (const bad of [{ uid: 1000 }, { mode: 0o644 }, { nlink: 2 }, { size: 161 }, { isFile: () => false }]) {
    assert.equal(safeOwnerMode({ ...file, ...bad }, 'snapshot'), false);
  }
  assert.equal(safeOwnerMode({ ...file, mode: 0o700, isDirectory: () => true }, 'dir'), true);
  assert.equal(safeOwnerMode({ ...file, mode: 0o755, isDirectory: () => true }, 'dir'), false);
});

test('authentic result can dwell 520ms and neither disappearance nor replay invents color', () => {
  const ui = new TouchIdVerdictPresentation();
  assert.equal(ui.accept({ result: 'match', sequence: ms(1000) }, ms(1020)), false);
  ui.promptChanged(true, ms(1100));
  ui.promptChanged(false, ms(1300));
  assert.equal(ui.visible(ms(1310)), null);
  const result = { result: 'match' as const, sequence: ms(1320) };
  assert.equal(ui.accept(result, ms(1340)), true);
  assert.equal(ui.visible(ms(1340 + DISPLAY_DWELL_MS - 1)), 'match');
  assert.equal(ui.accept(result, ms(1380)), false);
  assert.equal(ui.visible(ms(1340 + DISPLAY_DWELL_MS)), null);
  ui.promptChanged(true, ms(2000));
  assert.equal(ui.accept({ result: 'no-match', sequence: ms(2010) }, ms(2030)), true);
  assert.equal(ui.visible(ms(2031)), 'no-match');
  ui.reset();
  assert.equal(ui.visible(ms(2031)), null);
  assert.equal(ui.accept({ result: 'no-match', sequence: ms(2010) }, ms(2032)), false);
});

test('an unrelated or very late result cannot revive an old prompt', () => {
  const ui = new TouchIdVerdictPresentation();
  ui.promptChanged(true, ms(1000));
  assert.equal(ui.accept({ result: 'no-match', sequence: ms(999) }, ms(1100)), false);
  ui.promptChanged(false, ms(1200));
  assert.equal(ui.accept({ result: 'match', sequence: ms(4210) }, ms(4220)), false);
  assert.equal(ui.visible(ms(4221)), null);
});
