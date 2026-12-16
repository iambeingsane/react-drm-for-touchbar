import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import {
  resolveSessionBusOwner,
  parseBusAddressPath,
  getProxySocketPath,
  getOrStartSessionBusBridge,
  resetBridgeStateForTests,
  type BusOwnerInfo,
  type SessionBusBridgeDeps,
} from '../lib/utils/sessionBusBridge';
import { openBus, type BusFactory } from '../lib/utils/dbusSafe';

test('parseBusAddressPath extracts socket path from various formats', () => {
  assert.equal(parseBusAddressPath('unix:path=/run/user/1000/bus'), '/run/user/1000/bus');
  assert.equal(parseBusAddressPath('unix:path=/run/user/1000/bus,guid=123'), '/run/user/1000/bus');
  assert.equal(parseBusAddressPath('unix:path=/run/user/1000/bus;unix:path=/other'), '/run/user/1000/bus');
  assert.equal(parseBusAddressPath('unix:socket=/tmp/socket'), '/tmp/socket');
  assert.equal(parseBusAddressPath('tcp:host=localhost,port=1234'), null);
  assert.equal(parseBusAddressPath(undefined), null);
});

test('resolveSessionBusOwner finds user-owned socket and ignores root sockets', () => {
  // Test case 1: DBUS_SESSION_BUS_ADDRESS points to user socket
  const owner = resolveSessionBusOwner(
    'unix:path=/custom/bus',
    (p) => ({ uid: 1000, gid: 1000 }),
    () => true,
  );
  assert.deepEqual(owner, { socketPath: '/custom/bus', uid: 1000, gid: 1000 });

  // Test case 2: DBUS_SESSION_BUS_ADDRESS points to root socket (uid 0) - must ignore
  const rootOwner = resolveSessionBusOwner(
    'unix:path=/root/bus',
    (p) => ({ uid: 0, gid: 0 }),
    () => true,
  );
  // /root/bus has uid 0; fallback findUserRuntimeDir might find /run/user/1000/bus if running on host,
  // but if statFn returns uid 0 for all, it must be null:
  const noUser = resolveSessionBusOwner(
    'unix:path=/root/bus',
    () => ({ uid: 0, gid: 0 }),
    () => true,
  );
  assert.equal(noUser, null);
});

test('openBus: non-root branch calls plain sessionBus without bridge', () => {
  const calls: { kind: string; opts?: { busAddress?: string } }[] = [];
  const fakeBus = new EventEmitter();

  const fakeFactory: BusFactory = (kind, opts) => {
    calls.push({ kind, opts });
    return fakeBus as any;
  };

  let bridgeCalled = false;
  const bus = openBus('session', 'test-user', {
    busFactory: fakeFactory,
    getUid: () => 1000, // non-root
    getBridgeAddress: () => {
      bridgeCalled = true;
      return 'unix:path=/fake/proxy.sock';
    },
  });

  assert.equal(bridgeCalled, false, 'bridge must not be queried for non-root');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'session');
  assert.equal(calls[0].opts, undefined, 'non-root must not pass custom busAddress');
  assert.equal(fakeBus.listenerCount('error'), 1, 'error handler must be attached');
});

test('openBus: root branch queries bridge and passes proxy address', () => {
  const calls: { kind: string; opts?: { busAddress?: string } }[] = [];
  const fakeBus = new EventEmitter();

  const fakeFactory: BusFactory = (kind, opts) => {
    calls.push({ kind, opts });
    return fakeBus as any;
  };

  let bridgeCalled = false;
  const bus = openBus('session', 'test-root', {
    busFactory: fakeFactory,
    getUid: () => 0, // root
    getBridgeAddress: () => {
      bridgeCalled = true;
      return 'unix:path=/run/user/1000/touchbar-session-bus-proxy.sock';
    },
  });

  assert.equal(bridgeCalled, true, 'bridge must be queried for root');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'session');
  assert.deepEqual(calls[0].opts, {
    busAddress: 'unix:path=/run/user/1000/touchbar-session-bus-proxy.sock',
  });
  assert.equal(fakeBus.listenerCount('error'), 1, 'error handler must be attached');
});

test('openBus: root branch falls back to plain sessionBus if bridge returns null', () => {
  const calls: { kind: string; opts?: { busAddress?: string } }[] = [];
  const fakeBus = new EventEmitter();

  const fakeFactory: BusFactory = (kind, opts) => {
    calls.push({ kind, opts });
    return fakeBus as any;
  };

  const bus = openBus('session', 'test-root-fallback', {
    busFactory: fakeFactory,
    getUid: () => 0, // root
    getBridgeAddress: () => null, // bridge failed or unavailable
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'session');
  assert.equal(calls[0].opts, undefined, 'fallback must call plain sessionBus()');
  assert.equal(fakeBus.listenerCount('error'), 1);
});

test('openBus: system bus always calls systemBus regardless of root or non-root', () => {
  const calls: { kind: string; opts?: { busAddress?: string } }[] = [];
  const fakeBus = new EventEmitter();

  const fakeFactory: BusFactory = (kind, opts) => {
    calls.push({ kind, opts });
    return fakeBus as any;
  };

  let bridgeCalled = false;
  openBus('system', 'test-system-root', {
    busFactory: fakeFactory,
    getUid: () => 0,
    getBridgeAddress: () => {
      bridgeCalled = true;
      return 'unix:path=/proxy.sock';
    },
  });

  assert.equal(bridgeCalled, false, 'system bus must never query session bridge');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'system');
  assert.equal(calls[0].opts, undefined);
});

test('sessionBusBridge supervisor: non-root returns null immediately', () => {
  resetBridgeStateForTests();
  const addr = getOrStartSessionBusBridge({
    getUid: () => 1000,
  });
  assert.equal(addr, null);
});

test('sessionBusBridge supervisor: starts once, shares instance, and backs off on rapid exit', () => {
  resetBridgeStateForTests();

  let nowMs = 10000;
  let spawnCount = 0;
  const fakeChild = new EventEmitter() as ChildProcess & EventEmitter;
  fakeChild.exitCode = null;
  fakeChild.killed = false;
  fakeChild.kill = () => true as any;

  const fakeOwner: BusOwnerInfo = {
    socketPath: '/run/user/1000/bus',
    uid: 1000,
    gid: 1000,
  };

  const expectedProxy = getProxySocketPath(1000);
  let fileCreated = false;

  const deps: SessionBusBridgeDeps = {
    getUid: () => 0, // root
    resolveOwner: () => fakeOwner,
    spawnChild: () => {
      spawnCount++;
      fileCreated = true;
      return fakeChild;
    },
    now: () => nowMs,
    waitMs: () => {},
    checkFileExists: (p) => p === expectedProxy && fileCreated,
  };

  // First call starts the bridge
  const addr1 = getOrStartSessionBusBridge(deps);
  assert.equal(addr1, `unix:path=${expectedProxy}`);
  assert.equal(spawnCount, 1);

  // Second call shares the running instance without spawning another child
  const addr2 = getOrStartSessionBusBridge(deps);
  assert.equal(addr2, `unix:path=${expectedProxy}`);
  assert.equal(spawnCount, 1, 'must share active bridge instance');

  // Child exits shortly after (simulating a crash at uptime 200ms)
  nowMs += 200;
  fakeChild.exitCode = 1;
  fakeChild.emit('exit', 1, null);
  fileCreated = false;

  // Immediate retry within backoff window (1000ms) must return null without spawning
  nowMs += 100;
  const addrCrashImmediate = getOrStartSessionBusBridge(deps);
  assert.equal(addrCrashImmediate, null, 'must back off on rapid crash');
  assert.equal(spawnCount, 1, 'must not spawn during backoff period');

  // After backoff delay expires (> 2000ms), next call is allowed to restart
  nowMs += 2500;
  const fakeChild2 = new EventEmitter() as ChildProcess & EventEmitter;
  fakeChild2.exitCode = null;
  fakeChild2.killed = false;
  fakeChild2.kill = () => true as any;

  deps.spawnChild = () => {
    spawnCount++;
    fileCreated = true;
    return fakeChild2;
  };

  const addrRestart = getOrStartSessionBusBridge(deps);
  assert.equal(addrRestart, `unix:path=${expectedProxy}`);
  assert.equal(spawnCount, 2, 'restarts after backoff delay expires');

  resetBridgeStateForTests();
});
