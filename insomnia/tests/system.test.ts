import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFreezable, parseStatStartTime, DENIED_PROC_NAMES } from '../src/system';

const UID = 1000;
const SELF_PID = 4242;

function entry(pid: number, name: string, uid: number = UID) {
  return { pid, name, uid };
}

test('isFreezable keeps only the listed names, own uid, sane pids', () => {
  const names = new Set(['slack', 'discord']);
  assert.equal(isFreezable(entry(3001, 'slack'), names, SELF_PID, UID), true);
  assert.equal(isFreezable(entry(3002, 'DISCORD'), names, SELF_PID, UID), true, 'name match is case-insensitive');
  assert.equal(isFreezable(entry(3003, 'teams'), names, SELF_PID, UID), false, 'not in the list');
  assert.equal(isFreezable(entry(3004, 'slack', 999), names, SELF_PID, UID), false, 'other uid');
  assert.equal(isFreezable(entry(SELF_PID, 'node'), new Set(['node']), SELF_PID, UID), false, 'never the daemon itself');
  assert.equal(isFreezable(entry(1, 'slack'), names, SELF_PID, UID), false, 'pid 1');
  assert.equal(isFreezable(entry(2, 'slack'), names, SELF_PID, UID), false, 'pid 2');
});

test('isFreezable denies the hard-coded set no matter what the config says', () => {
  const everything = new Set([...DENIED_PROC_NAMES, 'niri', 'pipewire', 'wireplumber', 'systemd', 'zsh']);
  for (const name of ['niri', 'pipewire', 'wireplumber', 'systemd', 'zsh', 'bash', 'sudo']) {
    assert.equal(isFreezable(entry(3000 + name.length, name), everything, SELF_PID, UID), false, name);
  }
});

test('parseStatStartTime reads field 22 even when comm contains spaces and parens', () => {
  // 22 fields; comm (field 2) is "slack (office)" with a space and parens.
  const fields = ['3001', '(slack (office))', 'S', '1', '3001', '3001', '0', '-1', '4194560', '100', '0', '0', '0', '0', '0', '0', '0', '20', '0', '1', '0', '1234567', ...Array(20).fill('0')];
  const line = fields.join(' ');
  assert.equal(parseStatStartTime(line), 1234567);
});

test('parseStatStartTime returns null on garbage or a vanished process line', () => {
  assert.equal(parseStatStartTime(''), null);
  assert.equal(parseStatStartTime('3001 (x)'), null, 'no fields after comm');
  assert.equal(parseStatStartTime('not a stat line at all'), null);
});
