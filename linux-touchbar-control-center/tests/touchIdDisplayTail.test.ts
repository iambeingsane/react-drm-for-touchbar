import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { createTouchIdDisplay } from '../lib/services/touchIdDisplayState';
import type { DisplaySnapshot } from '../lib/services/touchIdVerifiedDisplay';

const ms = (n: number) => BigInt(n) * 1_000_000n;
function rig(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let stamp = ms(1000);
  let snapshot: DisplaySnapshot | null = null;
  let reads = 0;
  const shown: string[] = [];
  const ui = createTouchIdDisplay(state => shown.push(state), async () => {
    reads++;
    return snapshot;
  }, () => stamp);
  t.after(() => ui.stop());
  return {
    ui, shown, reads: () => reads,
    snapshot(value: DisplaySnapshot | null) { snapshot = value; },
    async step(delta: number) {
      stamp += ms(delta);
      t.mock.timers.tick(delta);
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

test('the same indicator stays neutral until a real match 1.2s after contact', async (t) => {
  const r = rig(t);
  r.ui.sessionChanged('fixture-A');
  r.ui.prompt(true);
  await r.step(1);
  r.ui.prompt(false);
  assert.deepEqual(r.shown, ['waiting', 'pending']);
  r.snapshot({ result: 'match', sequence: ms(2203) });
  await r.step(1204);
  assert.deepEqual(r.shown, ['waiting', 'pending', 'matched']);
  await r.step(519);
  assert.equal(r.shown.at(-1), 'matched');
  await r.step(2);
  assert.equal(r.shown.at(-1), 'idle');
  assert.equal(r.shown.filter(s => s === 'matched').length, 1);
});

test('initial session discovery arms an already visible prompt, but not an earlier result', async (t) => {
  const r = rig(t);
  r.ui.prompt(true);
  await r.step(30);
  assert.equal(r.reads(), 0);
  r.ui.sessionChanged('fixture-A');
  r.snapshot({ result: 'match', sequence: ms(1019) });
  await r.step(1);
  assert.deepEqual(r.shown, ['waiting']);
  r.snapshot({ result: 'no-match', sequence: ms(1050) });
  await r.step(100);
  assert.deepEqual(r.shown, ['waiting', 'failed']);
});

test('switching session never re-arms a previous prompt or accepts a foreign result', async (t) => {
  const r = rig(t);
  r.ui.sessionChanged('fixture-A');
  r.ui.prompt(true);
  await r.step(1);
  r.ui.sessionChanged(null);
  r.ui.sessionChanged('fixture-B');
  r.snapshot({ result: 'no-match', sequence: ms(1050) });
  await r.step(100);
  assert.equal(r.reads(), 1);
  assert.deepEqual(r.shown, ['waiting']);
  r.ui.prompt(false);
  r.ui.prompt(true);
  await r.step(1);
  assert.deepEqual(r.shown, ['waiting', 'idle', 'waiting']);
});

test('file freshness stays short and an expired post-contact window stays neutral', async (t) => {
  const r = rig(t);
  r.ui.sessionChanged('fixture-A');
  r.ui.prompt(true);
  await r.step(1);
  r.ui.prompt(false);
  r.snapshot({ result: 'no-match', sequence: ms(1100) });
  await r.step(1000);
  assert.deepEqual(r.shown, ['waiting', 'pending']);
  const before = r.reads();
  r.snapshot({ result: 'match', sequence: ms(4050) });
  await r.step(2100);
  assert.equal(r.reads(), before);
  assert.deepEqual(r.shown, ['waiting', 'pending', 'idle']);
});


test('delayed real no-match follows neutral without idle or revisiting pending', async (t) => {
  const r = rig(t);
  r.ui.sessionChanged('fixture-A');
  r.ui.prompt(true);
  await r.step(1);
  r.ui.prompt(false);
  await r.step(1250);
  assert.deepEqual(r.shown, ['waiting', 'pending']);
  r.snapshot({ result: 'no-match', sequence: ms(2290) });
  await r.step(100);
  assert.deepEqual(r.shown, ['waiting', 'pending', 'failed']);
  await r.step(550);
  assert.deepEqual(r.shown, ['waiting', 'pending', 'failed', 'idle']);
});

test('source/session cancellation closes pending immediately and cannot revive it', async (t) => {
  const r = rig(t);
  r.ui.sessionChanged('fixture-A');
  for (const cancel of [() => r.ui.sourceReset(), () => r.ui.sessionChanged(null)]) {
    r.ui.sessionChanged('fixture-A');
    r.ui.prompt(true);
    await r.step(1);
    r.ui.prompt(false);
    assert.equal(r.shown.at(-1), 'pending');
    cancel();
    assert.equal(r.shown.at(-1), 'idle');
    r.snapshot({ result: 'match', sequence: ms(1200) });
    await r.step(800);
    assert.equal(r.shown.at(-1), 'idle');
  }
});

test('result already visible at contact does not yield a second neutral hold', async (t) => {
  const r = rig(t);
  r.ui.sessionChanged('fixture-A');
  r.ui.prompt(true);
  r.snapshot({ result: 'match', sequence: ms(1002) });
  await r.step(100);
  r.ui.prompt(false);
  await r.step(600);
  assert.deepEqual(r.shown, ['waiting', 'matched', 'idle']);
});
