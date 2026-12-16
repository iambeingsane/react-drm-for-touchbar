import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recover } from '../src/recover';
import { Journal } from '../src/journal';
import { FakeSystem } from './fakeSystem';

// The "crashed" world: the journal says these changes were made, so the fake
// system is left in the changed state (display off, kbd 0, muted, apps frozen,
// power save on) and abandoned without cleanup.
function crashedWorld(entries: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-recover-'));
  const journal = new Journal(path.join(dir, 'journal.json'));
  const sys = new FakeSystem();
  sys.procs.push(
    { pid: 3001, name: 'slack', uid: sys.uid, startTime: 555 },
    { pid: 3002, name: 'renderer', uid: sys.uid, startTime: 556 },
  );
  for (const kind of entries) {
    switch (kind) {
      case 'session': journal.append({ kind: 'session', startedAt: 1 }); break;
      case 'display': journal.append({ kind: 'display' }); sys.displayOn = false; break;
      case 'kbd': journal.append({ kind: 'kbd', value: 2 }); sys.kbdBrightness = 0; break;
      case 'mute': journal.append({ kind: 'mute', value: false }); sys.mutedState = true; break;
      case 'frozen': journal.append({ kind: 'frozen', pid: 3001, startTime: 555 }); sys.signals.push('SIGSTOP:3001'); break;
      case 'frozen2': journal.append({ kind: 'frozen', pid: 3002, startTime: 556 }); sys.signals.push('SIGSTOP:3002'); break;
      case 'powersave': journal.append({ kind: 'powersave' }); sys.powerSaveOn = true; break;
    }
  }
  sys.inhibitorPids = [5555, 6666];
  return { dir, journal, sys };
}

test('a journal with every kind: recover restores each once and empties the journal', () => {
  const { sys, journal } = crashedWorld(['session', 'display', 'kbd', 'mute', 'frozen', 'frozen2', 'powersave']);
  recover(sys, journal, () => {});
  assert.equal(sys.displayOn, true, 'display back on');
  assert.equal(sys.kbdBrightness, 2, 'keyboard light back');
  assert.equal(sys.mutedState, false, 'audio unmuted');
  // Kill orphans first (lock released before the slow restores), then the
  // reverse journal replay.
  assert.deepEqual(sys.signals, ['SIGSTOP:3001', 'SIGSTOP:3002', 'SIGTERM:5555', 'SIGTERM:6666', 'SIGCONT:3002', 'SIGCONT:3001'], 'both apps continued exactly once, orphans killed first');
  assert.equal(sys.powerSaveOn, false, 'CPU mode restored');
  assert.deepEqual(sys.signals.filter(s => s.startsWith('SIGTERM')), ['SIGTERM:5555', 'SIGTERM:6666'], 'leftover inhibitors terminated');
  assert.deepEqual(journal.readAll(), [], 'journal emptied, session entry included');
});

test('recover is idempotent: the second run does nothing', () => {
  const { sys, journal } = crashedWorld(['display', 'kbd', 'mute', 'frozen', 'powersave']);
  recover(sys, journal, () => {});
  const afterFirst = [...sys.calls];
  const stats = recover(sys, journal, () => {});
  assert.deepEqual(stats, { restored: 0, killed: 0, crashed: null });
  assert.deepEqual(sys.calls, afterFirst, 'no restore action ran twice');
  assert.deepEqual(journal.readAll(), []);
});

test('a stale pid (process gone) is skipped but its entry is cleaned up', () => {
  const { sys, journal } = crashedWorld(['frozen']);
  sys.procs = sys.procs.filter(p => p.pid !== 3001); // died while frozen
  recover(sys, journal, () => {});
  assert.deepEqual(sys.signals.filter(s => s.startsWith('SIGCONT')), [], 'no SIGCONT for a dead pid');
  assert.deepEqual(journal.readAll(), []);
});

test('a reused pid (different start time) is never continued', () => {
  const { sys, journal } = crashedWorld(['frozen']);
  sys.reusePid(3001, 999999); // another process owns pid 3001 now
  recover(sys, journal, () => {});
  assert.deepEqual(sys.signals.filter(s => s.startsWith('SIGCONT')), [], 'pid-reuse guard holds');
  assert.deepEqual(journal.readAll(), []);
});

test('a journal that is already empty is a clean no-op', () => {
  const { sys, journal } = crashedWorld([]);
  sys.inhibitorPids = []; // no leftovers either
  const stats = recover(sys, journal, () => {});
  assert.deepEqual(stats, { restored: 0, killed: 0, crashed: null });
  assert.deepEqual(sys.calls, []);
});

test('recover reports a crashed session so status can show lastEnded{crashed}', () => {
  const { sys, journal } = crashedWorld(['session', 'kbd']);
  const stats = recover(sys, journal, () => {});
  assert.deepEqual(stats, {
    restored: 2, // the kbd undo + the stale session entry dropped
    killed: 2, // crashedWorld leaves two orphan inhibitors configured
    crashed: { startedAt: 1 },
  });
});

test('a clean journal reports no crashed session', () => {
  const { sys, journal } = crashedWorld([]);
  sys.inhibitorPids = [];
  assert.deepEqual(recover(sys, journal, () => {}), { restored: 0, killed: 0, crashed: null });
});
