import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, restore } from '../src/lidActions';
import { Journal } from '../src/journal';
import { FakeSystem } from './fakeSystem';
import type { Journal as JournalType, JournalEntry } from '../src/journal';

const FULL = {
  displayOff: true,
  keyboardLightOff: true,
  mute: true,
  freezeApps: ['slack'],
};

function setup(sysInit: (sys: FakeSystem) => void = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-lid-'));
  const file = path.join(dir, 'journal.json');
  const real = new Journal(file);
  const order: string[] = [];
  // Spy wrapper: records appends into the same sequence as the fake system's
  // actions, so the test can assert journal-before-change per action.
  const journal = {
    append: (e: JournalEntry) => {
      order.push(`journal:${e.kind}${e.pid !== undefined ? `:${e.pid}` : ''}`);
      real.append(e);
    },
    remove: (pred: (e: JournalEntry) => boolean) => real.remove(pred),
    readAll: () => real.readAll(),
  } as unknown as JournalType;
  const sys = new FakeSystem();
  sys.procs.push({ pid: 3001, name: 'slack', uid: sys.uid, startTime: 555 });
  sysInit(sys);
  // The fake's action record IS the shared sequence, so journal appends
  // (pushed by the spy) and system actions interleave in true call order.
  sys.calls = order;
  return { sys, journal, real, order, file };
}

test('closing the lid journals every change before making it', () => {
  const { sys, journal, order, real } = setup();
  apply(FULL, sys, journal);
  assert.deepEqual(order, [
    'journal:display', 'displayPower(false)',
    'journal:kbd', 'setKbdLight(0)',
    'journal:mute', 'setMuted(true)',
    'findProcs(slack)',
    'journal:frozen:3001', 'signal(SIGSTOP:3001)',
  ]);
  assert.deepEqual(real.readAll().map(e => e.kind), ['display', 'kbd', 'mute', 'frozen']);
});

test('opening the lid restores the exact previous values', () => {
  const { sys, journal, real } = setup();
  sys.procs.push({ pid: 3002, name: 'discord', uid: sys.uid, startTime: 777 });
  apply({ ...FULL, freezeApps: ['slack', 'discord'] }, sys, journal);
  assert.equal(sys.kbdBrightness, 0);
  assert.equal(sys.mutedState, true);
  assert.equal(sys.displayOn, false);
  assert.deepEqual(sys.signals, ['SIGSTOP:3001', 'SIGSTOP:3002']);

  restore(sys, journal);
  assert.equal(sys.kbdBrightness, 2, 'kbd 2 → 0 → 2');
  assert.equal(sys.mutedState, false, 'muted false → true → false');
  assert.equal(sys.displayOn, true);
  // Reverse replay (LIFO) is the plan's rule: the newest entry is undone first.
  assert.deepEqual(sys.signals, ['SIGSTOP:3001', 'SIGSTOP:3002', 'SIGCONT:3002', 'SIGCONT:3001']);
  assert.deepEqual(real.readAll(), [], 'journal empty after restore');
});

test('already-muted and already-dark are left alone: journaled nothing, restored nothing', () => {
  const { sys, journal, real, order } = setup(sys0 => {
    sys0.mutedState = true;
    sys0.kbdBrightness = 0;
  });
  apply(FULL, sys, journal);
  assert.deepEqual(order, [
    'journal:display', 'displayPower(false)',
    'findProcs(slack)',
    'journal:frozen:3001', 'signal(SIGSTOP:3001)',
  ], 'no kbd or mute entries');
  restore(sys, journal);
  assert.equal(sys.mutedState, true, 'already-muted stays muted after restore');
  assert.equal(sys.kbdBrightness, 0);
  assert.deepEqual(sys.signals, ['SIGSTOP:3001', 'SIGCONT:3001']);
  assert.deepEqual(real.readAll(), []);
});

test('unreadable mute state means: do not touch audio', () => {
  const { sys, journal, order } = setup(sys0 => {
    sys0.mutedState = null; // wpctl hung / missing
  });
  apply(FULL, sys, journal);
  assert.equal(order.some(c => c.startsWith('setMuted')), false);
  assert.equal(order.some(c => c === 'journal:mute'), false);
});

test('freeze matches only listed names of the own user', () => {
  const { sys, journal, real } = setup(sys0 => {
    sys0.procs.push(
      { pid: 3002, name: 'teams', uid: sys0.uid, startTime: 1 }, // not listed
      { pid: 3003, name: 'slack', uid: 999, startTime: 2 }, // other uid
      { pid: 3004, name: 'SLACK', uid: sys0.uid, startTime: 3 }, // name case differs
    );
  });
  apply(FULL, sys, journal);
  assert.deepEqual(sys.signals, ['SIGSTOP:3001', 'SIGSTOP:3004'], 'own-user listed slack only');
  assert.deepEqual(real.readAll().filter(e => e.kind === 'frozen').map(e => e.pid), [3001, 3004]);
});

test('freeze walks children first; restore continues parents first', () => {
  const { sys, journal, real } = setup();
  sys.procs.push({ pid: 3002, name: 'renderer', uid: sys.uid, startTime: 666, ppid: 3001 });
  apply(FULL, sys, journal);
  assert.deepEqual(sys.signals, ['SIGSTOP:3002', 'SIGSTOP:3001'], 'children frozen before parents');
  assert.deepEqual(
    real.readAll().filter(e => e.kind === 'frozen').map(e => e.pid),
    [3002, 3001],
    'journal order = freeze order',
  );
  restore(sys, journal);
  assert.deepEqual(
    sys.signals.slice(2),
    ['SIGCONT:3001', 'SIGCONT:3002'],
    'reverse replay continues parents before children',
  );
});

test('pid reuse between freeze and restore: no SIGCONT, entry still cleaned up', () => {
  const { sys, journal, real } = setup();
  apply(FULL, sys, journal);
  sys.reusePid(3001, 999999); // old slack died, a new process owns pid 3001
  restore(sys, journal);
  assert.deepEqual(sys.signals, ['SIGSTOP:3001'], 'no SIGCONT for the reused pid');
  assert.deepEqual(real.readAll(), [], 'entry removed anyway so restore completes');
});

test('a process that died while frozen: no SIGCONT, no leftovers', () => {
  const { sys, journal, real } = setup();
  apply(FULL, sys, journal);
  sys.procs = sys.procs.filter(p => p.pid !== 3001); // it died
  restore(sys, journal);
  assert.deepEqual(sys.signals, ['SIGSTOP:3001']);
  assert.deepEqual(real.readAll(), []);
});

test('unknown journal kinds are left alone by restore', () => {
  const { sys, journal, real } = setup();
  real.append({ kind: 'session', startedAt: 1 });
  apply(FULL, sys, journal);
  restore(sys, journal);
  assert.deepEqual(real.readAll(), [{ kind: 'session', startedAt: 1 }], 'session entry survives');
});

test('a powersave journal entry is undone by restore (CPU mode back)', () => {
  const { sys, journal, real } = setup();
  real.append({ kind: 'powersave' });
  sys.powerSaveOn = true;
  restore(sys, journal);
  assert.equal(sys.powerSaveOn, false, 'powerRestore ran');
  assert.deepEqual(real.readAll(), [], 'entry removed after the undo');
});

test('a failed restore action keeps its entry for the next restore', () => {
  const { sys, journal, real } = setup();
  apply(FULL, sys, journal);
  const realSet = sys.setKbdLight.bind(sys);
  let failed = false;
  sys.setKbdLight = (n: number) => {
    if (!failed) {
      failed = true;
      throw new Error('sysfs write failed once');
    }
    realSet(n);
  };
  restore(sys, journal);
  // Reverse replay: frozen, mute and display undid fine; the failing kbd write
  // keeps its entry. Expected leftovers: only 'kbd'.
  assert.deepEqual(real.readAll().map(e => e.kind), ['kbd'], 'kbd entry kept for retry');
  assert.equal(sys.kbdBrightness, 0, 'kbd untouched while the write fails');
  restore(sys, journal);
  assert.deepEqual(real.readAll(), [], 'second attempt succeeds');
  assert.equal(sys.kbdBrightness, 2);
});
