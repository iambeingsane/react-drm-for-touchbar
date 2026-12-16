import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HELPER = path.resolve(__dirname, '..', 'root', 'insomnia-power');

function makeFakeSysfs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-sysfs-'));
  for (const cpu of ['cpu0', 'cpu1']) {
    const dir = path.join(root, 'devices', 'system', 'cpu', cpu, 'cpufreq');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'scaling_governor'), 'performance\n');
    fs.writeFileSync(path.join(dir, 'energy_performance_preference'), 'balance_performance\n');
  }
  fs.mkdirSync(path.join(root, 'run'), { recursive: true });
  return root;
}

function run(root: string, ...args: string[]) {
  return spawnSync('bash', [HELPER, ...args], {
    env: { ...process.env, INSOMNIA_SYSFS: root },
    encoding: 'utf8',
    timeout: 10000,
  });
}

const governor = (root: string, cpu: string) =>
  fs.readFileSync(path.join(root, 'devices', 'system', 'cpu', cpu, 'cpufreq', 'scaling_governor'), 'utf8').trim();
const epp = (root: string, cpu: string) =>
  fs.readFileSync(path.join(root, 'devices', 'system', 'cpu', cpu, 'cpufreq', 'energy_performance_preference'), 'utf8').trim();

test('the helper passes bash -n', () => {
  const r = spawnSync('bash', ['-n', HELPER], { encoding: 'utf8' });
  assert.equal(r.status, 0, `bash -n failed: ${r.stderr}`);
});

if (spawnSync('shellcheck', ['--version'], { encoding: 'utf8' }).status === 0) {
  test('the helper passes shellcheck', () => {
    const r = spawnSync('shellcheck', [HELPER], { encoding: 'utf8' });
    assert.equal(r.status, 0, `shellcheck findings:\n${r.stdout}`);
  });
} else {
  test('shellcheck not installed — skipped', t => t.skip());
}

test('save records the original governor/EPP, then applies powersave/power', () => {
  const root = makeFakeSysfs();
  const r = run(root, 'save');
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  const state = fs.readFileSync(path.join(root, 'run', 'insomnia-power.state'), 'utf8');
  assert.match(state, /cpu0 .*performance balance_performance/);
  assert.match(state, /cpu1 .*performance balance_performance/);
  assert.equal(governor(root, 'cpu0'), 'powersave');
  assert.equal(epp(root, 'cpu1'), 'power');
});

test('save is idempotent: a second run does not clobber the recorded originals', () => {
  const root = makeFakeSysfs();
  assert.equal(run(root, 'save').status, 0);
  // Pretend a long session passed, then save again: the state file must still
  // hold the ORIGINAL values, not "powersave".
  const first = fs.readFileSync(path.join(root, 'run', 'insomnia-power.state'), 'utf8');
  assert.equal(run(root, 'save').status, 0);
  assert.equal(fs.readFileSync(path.join(root, 'run', 'insomnia-power.state'), 'utf8'), first);
  assert.equal(governor(root, 'cpu0'), 'powersave');
});

test('restore writes the originals back and removes the state file', () => {
  const root = makeFakeSysfs();
  assert.equal(run(root, 'save').status, 0);
  assert.equal(governor(root, 'cpu0'), 'powersave');
  const r = run(root, 'restore');
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  assert.equal(governor(root, 'cpu0'), 'performance', 'governor restored');
  assert.equal(epp(root, 'cpu1'), 'balance_performance', 'EPP restored');
  assert.equal(fs.existsSync(path.join(root, 'run', 'insomnia-power.state')), false, 'state file deleted');
});

test('restore without a state file is a no-op (exit 0)', () => {
  const root = makeFakeSysfs();
  const r = run(root, 'restore');
  assert.equal(r.status, 0);
  assert.equal(governor(root, 'cpu0'), 'performance', 'untouched');
});

test('a CPU without an EPP file still round-trips (older kernels)', () => {
  const root = makeFakeSysfs();
  fs.rmSync(path.join(root, 'devices', 'system', 'cpu', 'cpu1', 'cpufreq', 'energy_performance_preference'));
  assert.equal(run(root, 'save').status, 0);
  const state = fs.readFileSync(path.join(root, 'run', 'insomnia-power.state'), 'utf8');
  assert.match(state.split('\n').find(l => l.includes('cpu1'))!, / $/, 'cpu1 recorded with empty EPP');
  assert.equal(run(root, 'restore').status, 0);
  assert.equal(governor(root, 'cpu1'), 'performance');
});

test('any other argument exits 2 and reads nothing', () => {
  const root = makeFakeSysfs();
  for (const bad of ['', 'Save', 'save extra', '--help']) {
    const args = bad === '' ? [] : bad.split(' ');
    const r = run(root, ...args);
    assert.equal(r.status, 2, `expected exit 2 for ${JSON.stringify(args)}, got ${r.status}`);
  }
  assert.equal(fs.existsSync(path.join(root, 'run', 'insomnia-power.state')), false, 'no state written by a bad call');
});
