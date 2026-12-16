import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDaemon, type Daemon } from '../src/daemon';
import { Journal } from '../src/journal';
import { FakeSystem } from './fakeSystem';
import { loadConfig, DEFAULT_CONFIG } from '../src/config';
import { recover } from '../src/recover';
import { HOUR, MINUTE } from '../src/duration';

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

const SAFETY = { lowPowerBelow: 40, endBelow: 10, hotC: 90, criticalC: 97 };

async function withDaemon(
  t: any,
  fn: (d: Daemon, sys: FakeSystem, journalFile: string) => Promise<void>,
  opts: { log?: (msg: string) => void; config?: any } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-lid-test-'));
  const sockPath = path.join(dir, 'insomnia.sock');
  const journalFile = path.join(dir, 'journal.json');
  const sys = new FakeSystem();
  const config = opts.config ?? {
    lidClosed: { displayOff: false, keyboardLightOff: false, mute: false, freezeApps: [] },
    safety: SAFETY,
    lid: { lockOnClose: true, suspendAfterMin: 5 },
  };
  const daemon = await startDaemon({
    socketPath: sockPath,
    sys,
    journal: new Journal(journalFile),
    tickMs: 20,
    config,
    ...opts,
  });
  try {
    await fn(daemon, sys, journalFile);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('close, no session → lock called once, suspend after exactly 5 min (fake clock), not before', async t => {
  const logs: string[] = [];
  await withDaemon(t, async (daemon, sys) => {
    // Initial state: lid is open, unlocked
    assert.equal(sys.lockCalls, 0);
    assert.equal(sys.suspendCalls, 0);

    // Lid closes
    sys.lid = true;
    await new Promise(r => setTimeout(r, 60)); // allow tick to run

    assert.equal(sys.lockCalls, 1, 'lock must be called once on lid close');
    assert.equal(sys.locked, true);
    assert.equal(sys.suspendCalls, 0, 'suspend must not be called immediately');
    assert.match(logs.join('\n'), /lid closed — screen locked/);
    assert.match(logs.join('\n'), /suspend in 5 min \(no session\)/);

    // Check status via socket
    const st1 = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st1.lid, 'closed');
    assert.equal(st1.locked, true);
    assert.ok(st1.suspendIn <= 300 && st1.suspendIn >= 298, `suspendIn should be ~300s, got ${st1.suspendIn}`);

    // Advance 4 minutes (not yet 5 min)
    sys.advance(4 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 0, 'suspend must not be called at 4 min');

    const st2 = await request(daemon.socketPath, { cmd: 'status' });
    assert.ok(st2.suspendIn <= 60 && st2.suspendIn >= 58, `suspendIn should be ~60s, got ${st2.suspendIn}`);

    // Advance 1 more minute (total 5 min)
    sys.advance(1 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 1, 'suspend must be called after exactly 5 min');
    assert.match(logs.join('\n'), /suspending now \(countdown done\)/);
  }, { log: m => logs.push(m) });
});

test('close, open at 4 min → no suspend; close again → fresh 5-min timer', async t => {
  const logs: string[] = [];
  await withDaemon(t, async (daemon, sys) => {
    // Lid closes
    sys.lid = true;
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.lockCalls, 1);
    assert.equal(sys.suspendCalls, 0);

    // Advance 4 minutes
    sys.advance(4 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 0);

    // Lid opened within 5 min
    sys.lid = false;
    await new Promise(r => setTimeout(r, 60));

    const stOpen = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(stOpen.lid, 'open');
    assert.equal(stOpen.suspendIn, undefined, 'suspendIn countdown cancelled');
    assert.match(logs.join('\n'), /suspend countdown cancelled \(lid open\)/);

    // Advance 2 more minutes (total 6 minutes since first close)
    sys.advance(2 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 0, 'must not suspend while open');

    // Close lid again -> fresh 5-min timer
    sys.lid = true;
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.lockCalls, 2, 'lock called again on second lid close');

    // Advance 4 min
    sys.advance(4 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 0, 'fresh timer: not suspended at 4 min');

    // Advance 1 min (5 min total for second close)
    sys.advance(1 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 1, 'suspended after fresh 5 min countdown');
  }, { log: m => logs.push(m) });
});

test('close during session → lock, no suspend for 2 h; session timeout with lid closed → suspend 5 min later', async t => {
  const logs: string[] = [];
  await withDaemon(t, async (daemon, sys) => {
    // Start 2h session
    const startRes = await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    assert.equal(startRes.ok, true);

    // Lid closes during session
    sys.lid = true;
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.lockCalls, 1, 'locks screen on close even during session');
    assert.match(logs.join('\n'), /lid closed — session active, no suspend/);

    // Advance 1h59m fake time
    sys.advance(1 * HOUR + 59 * MINUTE);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 0, 'never suspends while session is active');

    // Advance past session end (timeout)
    sys.advance(2 * MINUTE);
    await new Promise(r => setTimeout(r, 60));

    const stEnded = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(stEnded.state, 'idle');
    assert.equal(stEnded.lastEnded?.reason, 'timeout');
    assert.equal(sys.suspendCalls, 0, 'session ended, 5-min countdown begins, no suspend yet');

    // Advance 4 min after session end
    sys.advance(4 * MINUTE);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 0);

    // Advance 1 min (5 min after session end)
    sys.advance(1 * MINUTE);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.suspendCalls, 1, 'suspends 5 min after session ends with lid closed');
  }, { log: m => logs.push(m) });
});

test('session ends on endBelow battery with lid closed → immediate suspend', async t => {
  await withDaemon(t, async (daemon, sys) => {
    // Start session
    await request(daemon.socketPath, { cmd: 'start', dur: '2h' });
    sys.lid = true;
    await new Promise(r => setTimeout(r, 60));
    assert.equal(sys.lockCalls, 1);
    assert.equal(sys.suspendCalls, 0);

    // Battery drops to critical (5% < endBelow: 10%) on battery
    sys.batteryReading = { percent: 5, charging: false, onAC: false };

    // Advance 30 ticks so powerCheck fires
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 20));
    }

    assert.equal(sys.suspendCalls, 1, 'immediate suspend when session ends for low battery');
  });
});

test('lock throws → suspend still happens on time', async t => {
  const logs: string[] = [];
  await withDaemon(t, async (daemon, sys) => {
    sys.lockThrows = true;

    // Lid closes
    sys.lid = true;
    await new Promise(r => setTimeout(r, 60));

    assert.equal(sys.lockCalls, 1, 'lock attempted');
    assert.equal(sys.locked, false, 'lock threw');
    assert.match(logs.join('\n'), /lock failed: fake: dms lock failed/);

    // Advance 5 min
    sys.advance(5 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));

    assert.equal(sys.suspendCalls, 1, 'suspend still called on time despite lock failure');
  }, { log: m => logs.push(m) });
});

test('systemctl suspend fails → permanent inhibitor released + logged', async t => {
  const logs: string[] = [];
  await withDaemon(t, async (daemon, sys) => {
    sys.suspendThrows = true;

    assert.equal(sys.permanentInhibitors.length, 1);
    const permInh = sys.permanentInhibitors[0];
    assert.equal(permInh.released, false);

    // Lid closes
    sys.lid = true;
    await new Promise(r => setTimeout(r, 60));

    // Advance 5 min
    sys.advance(5 * 60 * 1000);
    await new Promise(r => setTimeout(r, 60));

    assert.equal(sys.suspendCalls, 1, 'suspend was attempted');
    assert.equal(permInh.released, true, 'permanent inhibitor must be released when suspend fails');
    assert.match(logs.join('\n'), /cannot suspend system/);
  }, { log: m => logs.push(m) });
});

test('daemon stop → permanent inhibitor child released', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-stop-test-'));
  const sockPath = path.join(dir, 'insomnia.sock');
  const journalFile = path.join(dir, 'journal.json');
  const sys = new FakeSystem();
  const daemon = await startDaemon({
    socketPath: sockPath,
    sys,
    journal: new Journal(journalFile),
    tickMs: 20,
    config: {
      lidClosed: { displayOff: false, keyboardLightOff: false, mute: false, freezeApps: [] },
      safety: SAFETY,
      lid: { lockOnClose: true, suspendAfterMin: 5 },
    },
  });

  assert.equal(sys.permanentInhibitors.length, 1);
  const permInh = sys.permanentInhibitors[0];
  assert.equal(permInh.released, false, 'permanent inhibitor active while running');

  await daemon.close();
  assert.equal(permInh.released, true, 'permanent inhibitor released on daemon close');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('config parsing for new lid keys (defaults, 0, false, invalid)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-cfg-test-'));
  const file = path.join(dir, 'config.json');

  // 1. Missing file -> defaults include lid
  const cfgDefault = loadConfig(file);
  assert.deepEqual(cfgDefault.lid, { lockOnClose: true, suspendAfterMin: 5 });

  // 2. Custom values: suspendAfterMin: 0, lockOnClose: false
  fs.writeFileSync(file, JSON.stringify({ lid: { lockOnClose: false, suspendAfterMin: 0 } }));
  const cfgZero = loadConfig(file);
  assert.equal(cfgZero.lid.lockOnClose, false);
  assert.equal(cfgZero.lid.suspendAfterMin, 0);

  // 3. Invalid values fallback
  fs.writeFileSync(file, JSON.stringify({ lid: { lockOnClose: 'no', suspendAfterMin: -5 } }));
  const cfgInvalid = loadConfig(file);
  assert.equal(cfgInvalid.lid.lockOnClose, true);
  assert.equal(cfgInvalid.lid.suspendAfterMin, 5);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('recover.ts: lid closed and no session active → suspends system', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-recover-test-'));
  const journal = new Journal(path.join(dir, 'journal.json'));
  const sys = new FakeSystem();
  const logs: string[] = [];

  // Case 1: lid closed, no session active
  sys.lid = true;
  const stats1 = recover(sys, journal, m => logs.push(m));
  assert.equal(stats1.crashed, null);
  assert.equal(sys.suspendCalls, 1, 'recover must suspend if lid is closed and no session active');
  assert.match(logs.join('\n'), /lid is closed and no session was active — suspending system/);

  // Case 2: lid open, no session active
  sys.lid = false;
  sys.suspendCalls = 0;
  const stats2 = recover(sys, journal, m => logs.push(m));
  assert.equal(stats2.crashed, null);
  assert.equal(sys.suspendCalls, 0, 'recover must not suspend if lid is open');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('Phase 7b: permanent lid inhibitor survives startup recover and status reports lidInhibitor', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-lid-7b-'));
  const sockPath = path.join(dir, 'insomnia.sock');
  const journalFile = path.join(dir, 'journal.json');
  const sys = new FakeSystem();
  sys.trackInhibitorPids = true; // simulates /proc finding any spawned inhibitor

  const daemon = await startDaemon({
    socketPath: sockPath,
    sys,
    journal: new Journal(journalFile),
    tickMs: 20,
    config: {
      lidClosed: { displayOff: false, keyboardLightOff: false, mute: false, freezeApps: [] },
      safety: SAFETY,
      lid: { lockOnClose: true, suspendAfterMin: 5 },
    },
  });

  try {
    assert.equal(sys.permanentInhibitors.length, 1);
    assert.equal(sys.permanentInhibitors[0].alive(), true, 'permanent inhibitor must NOT be killed by startup recover');
    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.lidInhibitor, true, 'status --json must report lidInhibitor: true');
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Phase 7b: permanent lid inhibitor is re-acquired after child dies', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-lid-reacquire-'));
  const sockPath = path.join(dir, 'insomnia.sock');
  const journalFile = path.join(dir, 'journal.json');
  const sys = new FakeSystem();
  const logs: string[] = [];

  const daemon = await startDaemon({
    socketPath: sockPath,
    sys,
    journal: new Journal(journalFile),
    tickMs: 20,
    config: {
      lidClosed: { displayOff: false, keyboardLightOff: false, mute: false, freezeApps: [] },
      safety: SAFETY,
      lid: { lockOnClose: true, suspendAfterMin: 5 },
    },
    log: m => logs.push(m),
  });

  try {
    assert.equal(sys.permanentInhibitors.length, 1);
    assert.equal(sys.permanentInhibitors[0].alive(), true);

    // Simulate the inhibitor child dying behind the daemon's back
    sys.permanentInhibitors[0].die('fake: systemd-inhibit child terminated');
    assert.equal(sys.permanentInhibitors[0].alive(), false);

    // Allow daemon tick loop to detect the dead child and re-acquire
    await new Promise(r => setTimeout(r, 60));

    assert.equal(sys.permanentInhibitors.length, 2, 'daemon must re-acquire inhibitor');
    assert.equal(sys.permanentInhibitors[1].alive(), true, 're-acquired inhibitor is alive');

    const st = await request(daemon.socketPath, { cmd: 'status' });
    assert.equal(st.lidInhibitor, true, 'status reports lidInhibitor: true');
    assert.match(logs.join('\n'), /permanent lid inhibitor lost/);
    assert.match(logs.join('\n'), /permanent lid inhibitor re-acquired/);
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
