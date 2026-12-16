import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/cli';
import { Journal } from '../src/journal';
import { FakeSystem } from './fakeSystem';

function setupCliEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-cli-test-'));
  const journal = new Journal(path.join(dir, 'journal.json'));
  const sys = new FakeSystem();
  return { dir, journal, sys };
}

test('cli recover runs recovery on journal and inhibitors', async () => {
  const { journal, sys } = setupCliEnv();
  journal.append({ kind: 'mute', value: false });
  sys.mutedState = true;
  sys.inhibitorPids = [9999];

  const code = await main(['recover'], { system: sys, journal });
  assert.equal(code, 0, 'exit code 0');
  assert.equal(sys.mutedState, false, 'audio unmuted');
  assert.deepEqual(sys.signals, ['SIGTERM:9999'], 'inhibitor terminated');
  assert.deepEqual(journal.readAll(), [], 'journal emptied');
});

test('cli recover on empty journal is clean no-op', async () => {
  const { journal, sys } = setupCliEnv();
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: any[]) => logs.push(args.join(' '));
  try {
    const code = await main(['recover'], { system: sys, journal });
    assert.equal(code, 0);
    assert.ok(logs.some(l => l.includes('nothing to recover')), 'reported clean state');
  } finally {
    console.log = origLog;
  }
});

test('cli recover --json outputs json stats', async () => {
  const { journal, sys } = setupCliEnv();
  journal.append({ kind: 'display' });
  sys.displayOn = false;

  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: any[]) => logs.push(args.join(' '));
  try {
    const code = await main(['recover', '--json'], { system: sys, journal });
    assert.equal(code, 0);
    const parsed = JSON.parse(logs[logs.length - 1]);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.stats.restored, 1);
  } finally {
    console.log = origLog;
  }
});
