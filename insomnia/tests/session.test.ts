import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, type SessionEvents } from '../src/session';
import { FakeSystem } from './fakeSystem';
import { SECOND, MINUTE, HOUR, DAY } from '../src/duration';

type Recorded = { [K in keyof SessionEvents]: { name: K; payload: SessionEvents[K] } }[keyof SessionEvents];

function newSession() {
  const sys = new FakeSystem();
  const session = new Session(sys);
  const events: Recorded[] = [];
  session.on('started', p => events.push({ name: 'started', payload: p }));
  session.on('extended', p => events.push({ name: 'extended', payload: p }));
  session.on('ended', p => events.push({ name: 'ended', payload: p }));
  session.on('locklost', p => events.push({ name: 'locklost', payload: p }));
  session.on('reacquired', p => events.push({ name: 'reacquired', payload: p }));
  return { sys, session, events };
}

test('start acquires exactly one inhibitor and reports active with a countdown', () => {
  const { sys, session } = newSession();
  session.start(2 * HOUR);
  assert.equal(sys.inhibitors.length, 1, 'one inhibit call');
  assert.equal(sys.inhibitors[0].released, false, 'inhibitor held');
  assert.deepEqual(session.snapshot(), {
    state: 'active',
    endsAt: sys.now() + 2 * HOUR,
    remainingSec: 7200,
  });
});

test('stop releases the inhibitor and ends with reason stopped', () => {
  const { sys, session, events } = newSession();
  const t0 = sys.now();
  session.start(HOUR);
  session.stop();
  assert.equal(session.snapshot().state, 'idle');
  assert.equal(sys.inhibitors[0].released, true, 'inhibitor released');
  assert.deepEqual(events, [
    { name: 'started', payload: { endsAt: t0 + HOUR } },
    { name: 'ended', payload: { reason: 'stopped' } },
  ]);
});

test('start while active replaces the end time and still holds exactly one inhibitor', () => {
  const { sys, session, events } = newSession();
  const t0 = sys.now();
  session.start(2 * HOUR);
  sys.advance(10 * MINUTE);
  session.start(HOUR);
  assert.equal(sys.inhibitors.length, 1, 'no second inhibitor acquired');
  assert.equal(sys.inhibitors[0].released, false, 'the one inhibitor is still held');
  assert.equal(session.snapshot().endsAt, sys.now() + HOUR, 'end time replaced from now');
  assert.equal(events.filter(e => e.name === 'started').length, 2, 'started emitted for both');
  assert.equal(events.filter(e => e.name === 'extended').length, 0);
});

test('add extends an active session without touching the inhibitor', () => {
  const { sys, session } = newSession();
  const t0 = sys.now();
  session.start(HOUR);
  sys.advance(10 * MINUTE);
  session.add(30 * MINUTE);
  assert.equal(session.snapshot().endsAt, t0 + HOUR + 30 * MINUTE);
  assert.equal(sys.inhibitors.length, 1);
  assert.equal(sys.inhibitors[0].released, false);
});

test('add while idle throws', () => {
  const { session } = newSession();
  assert.throws(() => session.add(MINUTE), /not active/i);
});

test('tick past the end goes idle, releases the inhibitor and emits ended{reason:timeout}', () => {
  const { sys, session, events } = newSession();
  const t0 = sys.now();
  session.start(HOUR);
  sys.advance(HOUR + SECOND);
  session.tick(sys.now());
  assert.equal(session.snapshot().state, 'idle');
  assert.equal(sys.inhibitors[0].released, true, 'inhibitor released on expiry');
  assert.deepEqual(events, [
    { name: 'started', payload: { endsAt: t0 + HOUR } },
    { name: 'ended', payload: { reason: 'timeout' } },
  ]);
});

test('tick before the end changes nothing', () => {
  const { sys, session } = newSession();
  session.start(HOUR);
  sys.advance(HOUR - 1000);
  session.tick(sys.now());
  assert.equal(session.snapshot().state, 'active');
  assert.equal(sys.inhibitors[0].released, false);
});

test('forever never expires', () => {
  const { sys, session } = newSession();
  session.start(null);
  assert.deepEqual(session.snapshot(), { state: 'active', endsAt: null, remainingSec: null });
  sys.advance(100 * DAY);
  session.tick(sys.now());
  assert.equal(session.snapshot().state, 'active', 'still active long after any timed session would end');
  assert.equal(sys.inhibitors[0].released, false);
});

test('stop while idle is a no-op that emits nothing', () => {
  const { session, events } = newSession();
  session.stop();
  assert.deepEqual(events, []);
});

test('a lost sleep lock is detected on tick and re-acquired without touching the end time', () => {
  const { sys, session, events } = newSession();
  const t0 = sys.now();
  session.start(2 * HOUR);
  sys.inhibitors[0].die(); // systemd-inhibit died behind our back
  sys.advance(5 * MINUTE);
  session.tick(sys.now());
  assert.equal(session.snapshot().state, 'active', 'session survives the lost lock');
  assert.equal(session.snapshot().endsAt, t0 + 2 * HOUR, 'end time unchanged');
  assert.equal(sys.inhibitors.length, 2, 'a replacement inhibitor was acquired');
  assert.equal(sys.inhibitors[1].released, false, 'the replacement is held');
  assert.equal(events.filter(e => e.name === 'locklost').length, 1, 'locklost emitted once');
});

test('an expired session does not re-acquire the lock', () => {
  const { sys, session, events } = newSession();
  session.start(HOUR);
  sys.inhibitors[0].die(); // died, and the session expires on the same tick
  sys.advance(HOUR + SECOND);
  session.tick(sys.now());
  assert.equal(session.snapshot().state, 'idle');
  assert.equal(sys.inhibitors.length, 1, 'no replacement acquired for an expired session');
  assert.deepEqual(
    events.filter(e => e.name === 'locklost'),
    [],
  );
});

test('start with a dead held inhibitor takes a fresh one instead of reusing it', () => {
  const { sys, session } = newSession();
  session.start(2 * HOUR);
  sys.inhibitors[0].die();
  session.start(HOUR); // replace while active — must not reuse the dead lock
  assert.equal(sys.inhibitors.length, 2, 'dead lock was not reused');
  assert.equal(sys.inhibitors[1].released, false, 'the fresh lock is held');
  assert.equal(session.snapshot().endsAt, sys.now() + HOUR);
});

test('reacquired is only emitted once the replacement lock is seen alive on a tick', () => {
  const { sys, session, events } = newSession();
  session.start(2 * HOUR);
  sys.inhibitors[0].die();
  sys.advance(SECOND);
  session.tick(sys.now());
  assert.equal(session.snapshot().state, 'active');
  assert.equal(events.filter(e => e.name === 'reacquired').length, 0, 'not confirmed yet');
  sys.advance(SECOND);
  session.tick(sys.now());
  assert.equal(events.filter(e => e.name === 'reacquired').length, 1, 'confirmed on the next tick');
});

test('a lock that can never be taken ends the session after three dead ticks with lock-lost', () => {
  const { sys, session, events } = newSession();
  sys.deadLocks = true;
  session.start(HOUR); // the acquired inhibitor is born dead
  for (let i = 0; i < 3; i++) {
    sys.advance(SECOND);
    session.tick(sys.now());
  }
  assert.equal(session.snapshot().state, 'idle', 'the session gave up');
  const locklost = events.filter(e => e.name === 'locklost');
  assert.deepEqual(locklost.map(e => e.payload.streak), [1, 2, 3], 'one locklost per dead tick');
  assert.ok(
    locklost.every(e => e.payload.why === 'fake: the sleep lock is unavailable'),
    'locklost carries the reason',
  );
  assert.equal(events.filter(e => e.name === 'reacquired').length, 0, 'no false re-acquisition');
  const ended = events.find(e => e.name === 'ended');
  assert.deepEqual(ended && ended.payload, { reason: 'lock-lost' });
  assert.equal(sys.inhibitors.length, 3, 'no fourth attempt after giving up');
});
