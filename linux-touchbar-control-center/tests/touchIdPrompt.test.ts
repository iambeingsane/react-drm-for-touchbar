import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Message, MessageFlag, Variant } from 'dbus-next';
import { readFprintPrompt, watchTouchIdPrompt } from '../lib/services/touchIdPrompt';

const DBUS = 'org.freedesktop.DBus';
const FPRINT = 'net.reactivated.Fprint';
const KAI = 'org.kait2en.TouchId';
const reply = (sender: string, signature: string, body: unknown[]) => ({ sender, signature, body } as Message);
const owner = (name: string) => reply(DBUS, 's', [name]);
const need = (sender: string, value: boolean) => reply(sender, 'v', [new Variant('b', value)]);
const absent = () => Object.assign(new Error('no owner'), { type: 'org.freedesktop.DBus.Error.NameHasNoOwner' });

function scripted(...steps: Array<Message | Error>) {
  const requests: Message[] = [];
  const call = async (message: Message): Promise<Message> => {
    requests.push(message);
    const next = steps.shift();
    if (next instanceof Error) throw next;
    assert.ok(next, 'unexpected D-Bus call');
    return next;
  };
  return { requests, call };
}

test('reads only the exact passive property and never auto-starts a service', async () => {
  const reader = scripted(owner(':1.2'), need(':1.2', true), owner(':1.2'));
  assert.deepEqual(await readFprintPrompt(reader.call), { owner: ':1.2', state: 'waiting' });
  assert.deepEqual(reader.requests.map(m => [m.destination, m.interface, m.member, m.body]), [
    [DBUS, DBUS, 'GetNameOwner', [FPRINT]],
    [FPRINT, 'org.freedesktop.DBus.Properties', 'Get', ['net.reactivated.Fprint.Device', 'finger-needed']],
    [DBUS, DBUS, 'GetNameOwner', [FPRINT]],
  ]);
  assert.equal(reader.requests[1].path, '/net/reactivated/Fprint/Device/0');
  assert.ok(reader.requests.every(m => m.flags === MessageFlag.NO_AUTO_START));
  const cooled = scripted(owner(':1.2'), need(':1.2', false), owner(':1.2'));
  assert.deepEqual(await readFprintPrompt(cooled.call), { owner: ':1.2', state: 'idle' });
});

test('does not probe fprintd when absent, or treat other errors as absence', async () => {
  const reader = scripted(absent());
  assert.deepEqual(await readFprintPrompt(reader.call), { owner: null, state: 'idle' });
  assert.equal(reader.requests.length, 1);
  await assert.rejects(readFprintPrompt(scripted(new Error('denied')).call), /denied/);
});

test('rejects a replaced owner, foreign sender, or malformed Boolean', async () => {
  await assert.rejects(readFprintPrompt(scripted(owner(':1.2'), need(':1.2', true), owner(':1.3')).call));
  await assert.rejects(readFprintPrompt(scripted(owner(':1.2'), need(':1.3', true)).call));
  await assert.rejects(readFprintPrompt(scripted(owner(':1.2'), reply(':1.2', 'v', [{ signature: 'b', value: 'true' }])).call));
});

class FakeBus extends EventEmitter {
  calls: Message[] = [];
  closed = false;
  fprintOwner: string | null = ':1.2';
  legacyOwner: string | null = null;
  state: 'waiting' | 'idle' | 'stalled' = 'waiting';

  async call(message: Message): Promise<Message> {
    assert.ok(!this.closed, 'a closed connection must not get additional reads');
    this.calls.push(message);
    if (message.member === 'GetNameOwner') {
      const current = message.body[0] === FPRINT ? this.fprintOwner : this.legacyOwner;
      if (!current) throw absent();
      return owner(current);
    }
    if (message.member === 'Get') {
      if (this.state === 'stalled') return new Promise(() => { /* intentionally no reply */ });
      return need(this.fprintOwner!, this.state === 'waiting');
    }
    assert.equal(message.member, 'AddMatch');
    assert.equal(message.body.length, 1);
    assert.match(message.body[0], /^type='signal',sender='org\.kait2en\.TouchId',path='\/org\/kait2en\/TouchId',interface='org\.kait2en\.TouchId',member='Changed'$/);
    return reply(DBUS, '', []);
  }

  signal(sender: string, status: string) {
    const msg = Message.newSignal('/org/kait2en/TouchId', KAI, 'Changed', 's', [status]);
    msg.sender = sender;
    this.emit('message', msg);
  }

  disconnect() { this.closed = true; }
}

async function until(check: () => boolean) {
  const end = Date.now() + 1000;
  while (!check() && Date.now() < end) await delay(2);
  assert.ok(check(), 'expected watcher transition');
}

test('clears on owner changes, timeouts, and errors without an overlapping request', async () => {
  const first = new FakeBus();
  const next = new FakeBus();
  next.state = 'idle';
  const created: FakeBus[] = [];
  const observed: string[] = [];
  const stop = watchTouchIdPrompt(() => {
    const bus = created.length ? next : first;
    created.push(bus);
    return bus;
  }, state => observed.push(state), { activeMs: 8, idleMs: 8, timeoutMs: 30 });
  try {
    await until(() => observed.join() === 'waiting');
    first.fprintOwner = ':1.7';
    await until(() => observed.join() === 'waiting,idle,waiting');
    first.state = 'stalled';
    await until(() => first.closed && observed.at(-1) === 'idle');
    const gets = first.calls.filter(call => call.member === 'Get').length;
    await until(() => created.length === 2 && next.calls.length >= 3);
    assert.equal(first.calls.filter(call => call.member === 'Get').length, gets);
    next.state = 'waiting';
    await until(() => observed.at(-1) === 'waiting');
    next.emit('error', new Error('disconnected'));
    assert.equal(observed.at(-1), 'idle');
    assert.equal(next.closed, true);
  } finally {
    stop();
  }
  assert.ok(created.every(bus => bus.closed));
});

test('legacy fallback trusts the matched owner only and never reports auth outcomes', async () => {
  const bus = new FakeBus();
  bus.fprintOwner = null;
  bus.legacyOwner = ':1.8';
  const observed: string[] = [];
  const stop = watchTouchIdPrompt(() => bus, state => observed.push(state), { activeMs: 8, idleMs: 8, timeoutMs: 50 });
  try {
    await until(() => bus.calls.some(m => m.member === 'AddMatch'));
    await delay(2);
    bus.signal(':1.55', 'waiting');
    assert.deepEqual(observed, []);
    bus.signal(':1.8', 'waiting');
    assert.deepEqual(observed, ['waiting']);
    for (const value of ['scanning', 'matched', 'retry', 'failed']) bus.signal(':1.8', value);
    assert.deepEqual(observed, ['waiting', 'idle']);
    bus.fprintOwner = ':1.2';
    bus.state = 'idle';
    await until(() => bus.calls.some(m => m.member === 'Get'));
    await delay(2);
    bus.signal(':1.8', 'waiting');
    assert.deepEqual(observed, ['waiting', 'idle']);
  } finally {
    stop();
  }
  assert.ok(bus.closed);
});

test('preview does not open the desktop fingerprint bus', (t) => {
  const previous = process.env.REACT_DRM_BACKEND;
  process.env.REACT_DRM_BACKEND = 'preview';
  t.after(() => {
    if (previous === undefined) delete process.env.REACT_DRM_BACKEND;
    else process.env.REACT_DRM_BACKEND = previous;
  });
  const stop = watchTouchIdPrompt(() => {
    assert.fail('preview must not connect to fingerprint services');
  }, () => assert.fail('preview must not publish a real prompt'));
  stop();
});
