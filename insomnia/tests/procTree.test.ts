import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectProcTree, parseStatPpid, type ProcEntry } from '../src/system';

const UID = 1000;
const SELF = 4242;

function e(pid: number, name: string, uid = UID, ppid = 1): ProcEntry {
  return { pid, name, uid, ppid };
}

test('a matched app freezes its whole tree: children before parents, descendants need not match the name', () => {
  const entries = [
    e(100, 'firefox'),
    e(200, 'forkserver', UID, 100),
    e(201, 'isolated web co', UID, 200),
    e(202, 'web content', UID, 200),
    e(300, 'unrelated', UID, 1),
  ];
  // Post-order: descendants emitted first, then their parent; 300 is not in
  // the tree and name-matching is only required for the root.
  assert.deepEqual(selectProcTree(entries, new Set(['firefox']), SELF, UID), [201, 202, 200, 100]);
});

test('a denied child is skipped but its own subtree is still frozen', () => {
  const entries = [
    e(100, 'slack'),
    e(200, 'bash', UID, 100), // deny-listed name, in the tree
    e(201, 'renderer', UID, 200),
  ];
  assert.deepEqual(selectProcTree(entries, new Set(['slack']), SELF, UID), [201, 100]);
});

test('an other-uid child is skipped, its subtree is still walked', () => {
  const entries = [
    e(100, 'slack'),
    e(200, 'helper', 999, 100), // another user's process in our tree
    e(201, 'renderer', UID, 200),
  ];
  assert.deepEqual(selectProcTree(entries, new Set(['slack']), SELF, UID), [201, 100]);
});

test('two configured names sharing one tree are deduplicated', () => {
  const entries = [e(100, 'slack'), e(200, 'discord', UID, 100)];
  assert.deepEqual(
    selectProcTree(entries, new Set(['slack', 'discord']), SELF, UID),
    [200, 100],
    'each pid exactly once',
  );
});

test('process-tree cycles are safe', () => {
  const entries = [e(100, 'slack', UID, 200), e(200, 'helper', UID, 100)];
  assert.deepEqual(selectProcTree(entries, new Set(['slack']), SELF, UID), [200, 100]);
});

test('pid ≤ 2 and the daemon itself are never roots or descendants', () => {
  const entries = [
    e(1, 'slack'), // pid ≤ 2 would match the name
    e(4242, 'node', UID, 100), // the daemon's own pid inside the tree
    e(100, 'slack'),
  ];
  assert.deepEqual(selectProcTree(entries, new Set(['slack']), SELF, UID), [100]);
});

test('grandchildren through a skipped process still get frozen when safe', () => {
  const entries = [
    e(100, 'slack'),
    e(200, 'sudo', UID, 100), // denied
    e(201, 'worker', UID, 200),
    e(202, 'worker', 999, 200), // other uid — skipped individually
    e(203, 'worker2', UID, 200),
  ];
  assert.deepEqual(selectProcTree(entries, new Set(['slack']), SELF, UID), [201, 203, 100]);
});

test('parseStatPpid reads field 4 of /proc/<pid>/stat', () => {
  const line = '3001 (slack) S 1 3001 3001 0 -1 4194560 0 0 0 0 0 0 0 0 0 0 20 0 1 0 1234567 0 0 0';
  assert.equal(parseStatPpid(line), 1);
  const orphan = '3002 (x) Z 999 3002 0 0 0 0 0 0 0 0 0 0 0 0 0 20 0 1 0 555 0 0 0';
  assert.equal(parseStatPpid(orphan), 999);
});
