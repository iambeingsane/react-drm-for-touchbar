import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDaemon, type Daemon } from '../src/daemon';
import { Journal } from '../src/journal';
import * as lidActions from '../src/lidActions';
import { FakeSystem } from './fakeSystem';
import { HOUR, MINUTE } from '../src/duration';

// One request per connection, like the real CLI does. Resolves the first
// reply line.
function request(sockPath: string, obj: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const c = net.connect(sockPath);
    let buf = '';
    const timer = setTimeout(() => {
      c.destroy();
      reject(new Error('timeout waiting for reply'));
    }, 3000);
    c.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
    c.on('connect', () => c.write(JSON.stringify(obj) + '\n'));
    c.on('data', d => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      clearTimeout(timer);
      c.destroy();
      try {
        resolve(JSON.parse(buf.slice(0, nl)));
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function poll(fn: () => boolean | Promise<boolean>, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('poll timed out');
}

const SAFETY = { lowPowerBelow: 40, endBelow: 10, hotC: 90, criticalC: 97 };
const IDLE_CONFIG = {
  lidClosed: { displayOff: false, keyboardLightOff: false, mute: false, freezeApps: [] },
  safety: SAFETY,
};

async function withDaemon(
  t: any,
  fn: (d: Daemon, sys: FakeSystem, journalFile: string) => Promise<void>,
  opts: { log?: (msg: string) => void; config?: any } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sockPath = path.join(dir, 'insomnia.sock');
  const journalFile = path.join(dir, 'journal.json');
  const sys = new FakeSystem();
  const daemon = await startDaemon({
    socketPath: sockPath,
    sys,
    journal: new Journal(journalFile),
    tickMs: 20,
    config: opts.config ?? IDLE_CONFIG,
    ...opts,
  });
  try {
    await fn(daemon, sys, journalFile);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('status before anything is idle', async t => {
  await withDaemon(t, async daemon => {
    assert.deepEqual(await request(daemon.socketPath, { cmd: 'status' }), {
      ok: true,
      state: 'idle',
      endsAt: null,
      remainingSec: null,
      battery: { percent: 100, charging: false, onAC: true },
      tempC: 45,
      powerSave: false,
      lid: 'open',
      locked: false,
      lidInhibitor: true,
    });
  });
});

test('start/add/stop round-trip through the real socket', async t => {
  await withDaemon(t, async (daemon, sys) => {
    const t0 = sys.now();
    const started = await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.state, 'active');
    assert.equal(started.endsAt, t0 + 2 * HOUR);
    assert.equal(started.remainingSec, 7200);

    // start while active replaces, one inhibitor
    const replaced = await request(daemon.socketPath, { cmd: 'start', dur: '1h' });
    assert.equal(replaced.endsAt, sys.now() + HOUR);
    assert.equal(sys.inhibitors.length, 1);

    const extended = await request(daemon.socketPath, { cmd: 'add', dur: '30m' });
    assert.equal(extended.endsAt, sys.now() + HOUR + 30 * MINUTE);

    const stopped = await request(daemon.socketPath, { cmd: 'stop' });
    assert.equal(stopped.state, 'idle');
    assert.equal(sys.inhibitors[0].released, true, 'stop released the inhibitor');
  });
});

test('the socket file is 0600 and the journal tracks the session', async t => {
  await withDaemon(t, async (daemon, sys, journalFile) => {
    const mode = fs.statSync(daemon.socketPath).mode & 0o777;
    assert.equal(mode, 0o600, `socket mode was ${mode.toString(8)}`);

    // The journal file is created lazily on the first append, not at startup.
    assert.equal(fs.existsSync(journalFile), false, 'journal untouched before any session');

    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    assert.deepEqual(JSON.parse(fs.readFileSync(journalFile, 'utf8')), [
      { kind: 'session', startedAt: sys.now() },
    ]);

    await request(daemon.socketPath, { cmd: 'stop' });
    assert.deepEqual(JSON.parse(fs.readFileSync(journalFile, 'utf8')), [], 'journal empty again after stop');
  });
});

test('a timed session expires by itself: inhibitor released, reason timeout, journal cleared', async t => {
  await withDaemon(t, async (daemon, sys) => {
    await request(daemon.socketPath, { cmd: 'start', dur: '1h' });
    sys.advance(HOUR + 1000);
    await poll(async () => (await request(daemon.socketPath, { cmd: 'status' })).state === 'idle', 2000);
    const final = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(final.lastEnded.reason, 'timeout');
    assert.equal(typeof final.lastEnded.at, 'number');
    assert.equal(sys.inhibitors[0].released, true, 'daemon released the inhibitor on expiry');
  });
});

test('forever does not expire even after a very long tick', async t => {
  await withDaemon(t, async (daemon, sys) => {
    await request(daemon.socketPath, { cmd: 'start', dur: 'forever' });
    sys.advance(1000 * HOUR);
    await new Promise(r => setTimeout(r, 60));
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.state, 'active');
    assert.equal(st.endsAt, null);
    assert.equal(st.remainingSec, null);
  });
});

test('bad input gets ok:false with a message, not a crash', async t => {
  await withDaemon(t, async daemon => {
    const badDur = await request(daemon.socketPath, { cmd: 'start', dur: 'tomorrow' });
    assert.equal(badDur.ok, false);
    assert.match(badDur.error, /invalid duration/i);

    const unknown = await request(daemon.socketPath, { cmd: 'explode' });
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /unknown command/i);

    const addIdle = await request(daemon.socketPath, { cmd: 'add', dur: '30m' });
    assert.equal(addIdle.ok, false);
    assert.match(addIdle.error, /not active/i);
  });
});

test('session events are logged', async t => {
  const lines: string[] = [];
  await withDaemon(t, async daemon => {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    await request(daemon.socketPath, { cmd: 'add', dur: '30m' });
    await request(daemon.socketPath, { cmd: 'stop' });
    assert.equal(lines.some(l => /listening/.test(l)), true, 'daemon logs that it is listening');
    assert.equal(lines.some(l => /session started/.test(l)), true, 'start is logged');
    assert.equal(lines.some(l => /session extended/.test(l)), true, 'add is logged');
    assert.equal(lines.some(l => /session ended \(stopped\)/.test(l)), true, 'stop is logged with the reason');
  }, { log: m => lines.push(m) });
});

test('a lost lock is re-acquired by the tick and logged', async t => {
  const lines: string[] = [];
  await withDaemon(t, async (daemon, sys) => {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    sys.inhibitors[0].die();
    await poll(() => sys.inhibitors.length === 2, 2000);
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.state, 'active', 'session continues on the replacement lock');
    assert.equal(lines.some(l => /sleep lock lost/.test(l)), true, 'lock loss is logged');
  }, { log: m => lines.push(m) });
});

test('a lock that can never be taken: ended{lock-lost}, honest logs, no false re-acquired', async t => {
  const lines: string[] = [];
  await withDaemon(t, async (daemon, sys) => {
    await request(daemon.socketPath, { cmd: 'start', dur: '10m' });
    sys.inhibitors[0].die(); // the acquired lock dies (fake systemd-inhibit exits 1)
    sys.deadLocks = true; // every replacement is born dead — the lock can never be taken
    await poll(async () => (await request(daemon.socketPath, { cmd: 'status' })).state === 'idle', 2000);
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.lastEnded.reason, 'lock-lost', 'status reports why the session ended');
    assert.equal(typeof st.lastEnded.at, 'number');
    assert.equal(lines.some(l => /could not take the sleep lock/.test(l)), true, 'failure is logged');
    assert.equal(lines.some(l => /session ended \(lock-lost\)/.test(l)), true);
    assert.equal(
      lines.some(l => /re-acquired/.test(l)),
      false,
      'must not claim re-acquisition that never happened',
    );
  }, { log: m => lines.push(m) });
});

test('lid closed mid-session applies, lid open restores, journal reflects both', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sys = new FakeSystem();
  sys.kbdBrightness = 2;
  sys.mutedState = false;
  sys.procs.push({ pid: 3001, name: 'slack', uid: sys.uid, startTime: 555 });
  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys,
    journal: new Journal(path.join(dir, 'journal.json')),
    tickMs: 20,
    config: { lidClosed: { displayOff: true, keyboardLightOff: true, mute: true, freezeApps: ['slack'] }, safety: SAFETY },
  });
  try {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    sys.lid = true;
    await poll(async () => sys.displayOn === false, 2000);
    const entries = JSON.parse(fs.readFileSync(path.join(dir, 'journal.json'), 'utf8'));
    assert.deepEqual(entries.map((e: any) => e.kind), ['session', 'display', 'kbd', 'mute', 'frozen']);
    assert.equal(sys.kbdBrightness, 0);
    assert.equal(sys.mutedState, true);
    assert.deepEqual(sys.signals, ['SIGSTOP:3001']);

    sys.lid = false;
    await poll(async () => sys.displayOn === true, 2000);
    const after = JSON.parse(fs.readFileSync(path.join(dir, 'journal.json'), 'utf8'));
    assert.deepEqual(after.map((e: any) => e.kind), ['session'], 'only the session entry remains');
    assert.equal(sys.kbdBrightness, 2, 'kbd restored');
    assert.equal(sys.mutedState, false, 'unmuted');
    assert.deepEqual(sys.signals, ['SIGSTOP:3001', 'SIGCONT:3001']);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a session ending while the lid is closed restores before releasing the inhibitor', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sys = new FakeSystem();
  sys.procs.push({ pid: 3001, name: 'slack', uid: sys.uid, startTime: 555 });
  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys,
    journal: new Journal(path.join(dir, 'journal.json')),
    tickMs: 20,
    config: { lidClosed: { displayOff: true, keyboardLightOff: true, mute: true, freezeApps: ['slack'] }, safety: SAFETY },
  });
  try {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    sys.lid = true;
    await poll(async () => sys.signals.length === 1, 2000); // frozen
    await request(daemon.socketPath, { cmd: 'stop' });
    const restored = sys.calls.indexOf('setKbdLight(2)');
    const released = sys.calls.indexOf('inhibitor-released');
    assert.ok(restored !== -1, 'restore ran');
    assert.ok(released !== -1, 'inhibitor was released');
    assert.ok(restored < released, `restore (${restored}) must happen before release (${released})`);
    assert.deepEqual(sys.signals, ['SIGSTOP:3001', 'SIGCONT:3001'], 'frozen app continued');
    const entries = JSON.parse(fs.readFileSync(path.join(dir, 'journal.json'), 'utf8'));
    assert.deepEqual(entries, [], 'journal fully cleaned up');
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('low battery enters power save: journaled before the change, visible in status', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sys = new FakeSystem();
  sys.batteryReading = { percent: 20, charging: false, onAC: false };
  const journalFile = path.join(dir, 'journal.json');
  const real = new Journal(journalFile);
  const journal: any = {
    append: (e: any) => {
      sys.calls.push(`journal:${e.kind}`);
      real.append(e);
    },
    remove: (p: any) => real.remove(p),
    readAll: () => real.readAll(),
  };
  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys,
    journal,
    tickMs: 20,
    config: { lidClosed: IDLE_CONFIG.lidClosed, safety: SAFETY },
  });
  try {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    await poll(() => sys.powerSaveOn, 2000);
    const i = sys.calls.indexOf('journal:powersave');
    const j = sys.calls.indexOf('powerSave()');
    assert.ok(i !== -1 && j !== -1 && i < j, `journal (${i}) must come before powerSave (${j})`);
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.powerSave, true);
    assert.deepEqual(st.battery, { percent: 20, charging: false, onAC: false });
    assert.equal(st.tempC, 45);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('plugging into AC leaves power save and clears the journal entry', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sys = new FakeSystem();
  sys.batteryReading = { percent: 20, charging: false, onAC: false };
  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys,
    journal: new Journal(path.join(dir, 'journal.json')),
    tickMs: 20,
    config: { lidClosed: IDLE_CONFIG.lidClosed, safety: SAFETY },
  });
  try {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    await poll(() => sys.powerSaveOn, 2000);
    sys.batteryReading = { percent: 80, charging: true, onAC: true };
    await poll(() => !sys.powerSaveOn, 2000);
    assert.ok(sys.calls.includes('powerRestore()'), 'powerRestore ran');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'journal.json'), 'utf8')), [{ kind: 'session', startedAt: sys.now() }], 'only the session entry remains');
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a healthy reading never touches the CPU mode', async t => {
  await withDaemon(t, async daemon => {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    await new Promise(r => setTimeout(r, 40 * 20)); // two check cycles
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.powerSave, false);
  });
});

test('critical heat ends the session; restore runs before the inhibitor is released', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sys = new FakeSystem();
  sys.lid = true; // lid closed: apply runs, so restore has something to undo
  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys,
    journal: new Journal(path.join(dir, 'journal.json')),
    tickMs: 20,
    config: { lidClosed: { displayOff: false, keyboardLightOff: true, mute: false, freezeApps: [] }, safety: SAFETY },
  });
  try {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    await poll(() => sys.kbdBrightness === 0, 2000); // lid actions applied
    sys.tempC = 98;
    await poll(async () => (await request(daemon.socketPath, { cmd: 'status' })).state === 'idle', 2000);
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.lastEnded.reason, 'too-hot');
    const restored = sys.calls.indexOf('setKbdLight(2)');
    const released = sys.calls.indexOf('inhibitor-released');
    assert.ok(restored !== -1 && released !== -1 && restored < released, `restore (${restored}) before release (${released})`);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a battery below endBelow ends the session with battery-low', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sys = new FakeSystem();
  sys.batteryReading = { percent: 5, charging: false, onAC: false };
  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys,
    journal: new Journal(path.join(dir, 'journal.json')),
    tickMs: 20,
    config: { lidClosed: IDLE_CONFIG.lidClosed, safety: SAFETY },
  });
  try {
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    await poll(async () => (await request(daemon.socketPath, { cmd: 'status' })).state === 'idle', 2000);
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.lastEnded.reason, 'battery-low');
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after a crash mid-session, the next daemon start restores everything', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const journalFile = path.join(dir, 'journal.json');
  const cfg = {
    lidClosed: { displayOff: true, keyboardLightOff: true, mute: true, freezeApps: ['slack'] },
    safety: SAFETY,
  };

  // The crashed daemon's world: lid actions applied, power save on, journal
  // written — then the process died without any cleanup.
  const crashed = new FakeSystem();
  crashed.procs.push({ pid: 3001, name: 'slack', uid: crashed.uid, startTime: 555 });
  const crashedJournal = new Journal(journalFile);
  lidActions.apply(cfg.lidClosed, crashed, crashedJournal);
  crashedJournal.append({ kind: 'powersave' });
  crashed.powerSaveOn = true;
  assert.equal(crashedJournal.readAll().length, 5, 'crash left journal entries behind');

  // The next start sees the same leftover machine state:
  const next = new FakeSystem();
  next.procs.push({ pid: 3001, name: 'slack', uid: next.uid, startTime: 555 });
  next.displayOn = false;
  next.kbdBrightness = 0;
  next.mutedState = true;
  next.powerSaveOn = true;
  next.inhibitorPids = [5555]; // the systemd-inhibit child outlived its parent

  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys: next,
    journal: new Journal(journalFile),
    tickMs: 20,
    config: cfg,
  });
  try {
    // Recovery runs before the socket opens, so the very first request
    // already sees a restored machine.
    assert.deepEqual(JSON.parse(fs.readFileSync(journalFile, 'utf8')), [], 'startup recovery emptied the journal');
    assert.equal(next.displayOn, true, 'display back on');
    assert.equal(next.kbdBrightness, 2, 'keyboard light back');
    assert.equal(next.mutedState, false, 'audio unmuted');
    assert.equal(next.powerSaveOn, false, 'CPU mode restored');
    // Recovery order: the orphan inhibitor is killed first (lock released
    // before the slow restores), then the journal replay continues the app.
    assert.deepEqual(next.signals, ['SIGTERM:5555', 'SIGCONT:3001']);
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.state, 'idle');
    assert.equal(st.powerSave, false);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('close() stops any active session, removes the socket file', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const sockPath = path.join(dir, 'insomnia.sock');
  const sys = new FakeSystem();
  const daemon = await startDaemon({ socketPath: sockPath, sys, journal: new Journal(path.join(dir, 'journal.json')), tickMs: 20 });
  await request(sockPath, { cmd: 'start', dur: '2h' });
  await daemon.close();
  assert.equal(sys.inhibitors[0].released, true, 'close released the inhibitor');
  assert.equal(fs.existsSync(sockPath), false, 'socket file removed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a crashed previous session surfaces as lastEnded{reason:crashed}', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-daemon-'));
  const journalFile = path.join(dir, 'journal.json');
  // The crashed daemon left a session entry behind.
  const crashedJournal = new Journal(journalFile);
  crashedJournal.append({ kind: 'session', startedAt: 1791740397183 });

  const daemon = await startDaemon({
    socketPath: path.join(dir, 'insomnia.sock'),
    sys: new FakeSystem(),
    journal: new Journal(journalFile),
    tickMs: 20,
    config: IDLE_CONFIG,
  });
  try {
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.state, 'idle');
    assert.deepEqual(st.lastEnded, { reason: 'crashed', at: 1791740397183 });
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
