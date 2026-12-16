import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveNiriSocket, RealSystem } from '../src/system';

test('resolveNiriSocket picks newest alive niri socket', () => {
  const fakeFiles = [
    'niri.wayland-1.100.sock',
    'niri.wayland-1.200.sock',
    'other.sock',
    'niri.wayland-1.300.sock',
  ];
  const alivePids = new Set([100, 300]); // 200 is dead
  const mtimes: Record<string, number> = {
    '/fake/niri.wayland-1.100.sock': 1000,
    '/fake/niri.wayland-1.200.sock': 5000, // newest but dead
    '/fake/niri.wayland-1.300.sock': 3000, // newest alive
  };

  const resolved = resolveNiriSocket(
    '/fake',
    pid => alivePids.has(pid),
    () => fakeFiles,
    p => ({ mtimeMs: mtimes[p] ?? 0 }),
  );

  assert.equal(resolved, '/fake/niri.wayland-1.300.sock');
});

test('resolveNiriSocket returns null when no alive sockets exist', () => {
  const fakeFiles = ['niri.wayland-1.200.sock', 'random.sock'];
  const resolved = resolveNiriSocket(
    '/fake',
    () => false, // all dead
    () => fakeFiles,
    () => ({ mtimeMs: 1000 }),
  );
  assert.equal(resolved, null);
});

test('displayPower passes NIRI_SOCKET and retries once on failure', () => {
  const realSystem = new RealSystem();
  let calls = 0;
  const passedEnvs: (NodeJS.ProcessEnv | undefined)[] = [];
  let socketCount = 0;

  const mockResolve = () => {
    socketCount++;
    return socketCount === 1 ? '/run/user/1000/niri.wayland-1.old.sock' : '/run/user/1000/niri.wayland-1.new.sock';
  };

  const mockExec = (cmd: string, args: string[], env?: NodeJS.ProcessEnv): string => {
    calls++;
    passedEnvs.push(env);
    if (calls === 1) {
      throw new Error('Command failed: niri msg action power-on-monitors (stale socket)');
    }
    return '';
  };

  realSystem.displayPower(true, {
    resolveSocket: mockResolve,
    exec: mockExec,
  });

  assert.equal(calls, 2, 'displayPower must retry once on failure');
  assert.equal(passedEnvs[0]?.NIRI_SOCKET, '/run/user/1000/niri.wayland-1.old.sock');
  assert.equal(passedEnvs[1]?.NIRI_SOCKET, '/run/user/1000/niri.wayland-1.new.sock');
});

test('displayPower throws if retry also fails', () => {
  const realSystem = new RealSystem();
  let calls = 0;

  const mockExec = (): string => {
    calls++;
    throw new Error('Connection refused');
  };

  assert.throws(
    () => realSystem.displayPower(true, {
      resolveSocket: () => '/run/user/1000/niri.sock',
      exec: mockExec,
    }),
    /Connection refused/,
  );

  assert.equal(calls, 2, 'attempted twice before rethrowing');
});
