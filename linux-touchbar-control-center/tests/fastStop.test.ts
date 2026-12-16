import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import {
  getOrStartSessionBusBridge,
  stopSessionBusBridge,
  resetBridgeStateForTests,
  getProxySocketPath,
  type BusOwnerInfo,
  type SessionBusBridgeDeps,
} from '../lib/utils/sessionBusBridge';

test('module importing sessionBusBridge exits promptly on SIGTERM', async () => {
  const bridgeModulePath = path.resolve(__dirname, '../lib/utils/sessionBusBridge');
  const childScript = `
    import '${bridgeModulePath}';
    setInterval(() => {}, 1000);
    process.stdout.write('READY\\n');
  `;
  const child = spawn(process.execPath, ['--import', 'tsx', '-e', childScript], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (d) => {
      if (d.toString().includes('READY')) resolve();
    });
    child.stderr.on('data', (d) => {
      process.stderr.write(d);
    });
    child.on('error', reject);
  });

  child.kill('SIGTERM');

  const exitResult = await Promise.race([
    new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.on('exit', (code, signal) => resolve({ code, signal }));
    }),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
  ]);

  if (exitResult === null) {
    child.kill('SIGKILL');
    assert.fail('Child process hung on SIGTERM! sessionBusBridge registered signal listeners without exiting.');
  }

  assert.ok(true, 'Child exited on SIGTERM');
});

test('shutdown: bridge child is killed when stopSessionBusBridge is called', () => {
  resetBridgeStateForTests();

  let killedSignal: string | null = null;
  const fakeChild = new EventEmitter() as any;
  fakeChild.exitCode = null;
  fakeChild.killed = false;
  fakeChild.kill = (sig: string) => {
    killedSignal = sig;
    fakeChild.killed = true;
    return true;
  };

  const fakeOwner: BusOwnerInfo = {
    socketPath: '/run/user/1000/bus',
    uid: 1000,
    gid: 1000,
  };
  const expectedProxy = getProxySocketPath(1000);

  const deps: SessionBusBridgeDeps = {
    getUid: () => 0,
    resolveOwner: () => fakeOwner,
    spawnChild: () => fakeChild,
    now: () => Date.now(),
    waitMs: () => {},
    checkFileExists: (p) => p === expectedProxy,
  };

  getOrStartSessionBusBridge(deps);
  assert.equal(killedSignal, null, 'child should not be killed yet');

  stopSessionBusBridge();
  assert.equal(killedSignal, 'SIGTERM', 'bridge child must be killed with SIGTERM on stop');

  resetBridgeStateForTests();
});

test('blocked worker in readSync on FIFO: SIGKILL shutdown exits immediately past blocked workers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-stop-fifo-'));
  const fifoPath = path.join(tmpDir, 'test.fifo');
  execSync(`mkfifo ${fifoPath}`);

  // Child script starts an evdev-style Worker blocked in fs.readSync on the FIFO,
  // then installs the Phase 8b shutdown handler (using process.kill(process.pid, 'SIGKILL')).
  const bridgeModulePath = path.resolve(__dirname, '../lib/utils/sessionBusBridge');
  const childScript = `
    const { Worker } = require('worker_threads');
    const fs = require('fs');
    const { stopSessionBusBridge } = require('${bridgeModulePath}');

    const writeFd = fs.openSync('${fifoPath}', fs.constants.O_RDWR);

    const worker = new Worker(\`
      const { parentPort, workerData } = require('worker_threads');
      const fs = require('fs');
      const fd = fs.openSync(workerData.fifoPath, 'r');
      parentPort.postMessage('opened');
      const buf = Buffer.alloc(24);
      // Blocks in readSync until data or EOF:
      fs.readSync(fd, buf, 0, 24, null);
    \`, { eval: true, workerData: { fifoPath: '${fifoPath}' } });

    let shuttingDown = false;
    function shutdown(signal = 'signal') {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(\`react-drm: shutting down (\${signal})\`);
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000).unref();
      try { stopSessionBusBridge(); } catch {}
      // Phase 8b: SIGKILL terminates the process immediately past blocked workers
      process.kill(process.pid, 'SIGKILL');
    }

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    worker.on('message', (msg) => {
      if (msg === 'opened') {
        // Small delay so worker enters readSync
        setTimeout(() => process.stdout.write('READY\\n'), 50);
      }
    });
  `;

  const child = spawn(process.execPath, ['--import', 'tsx', '-e', childScript], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  child.stderr.on('data', (d) => process.stderr.write(d));

  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (d) => {
      if (d.toString().includes('READY')) resolve();
    });
    child.on('error', reject);
  });

  const t0 = Date.now();
  child.kill('SIGTERM');

  const exitResult = await Promise.race([
    new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.on('exit', (code, signal) => resolve({ code, signal }));
    }),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
  ]);

  const elapsedMs = Date.now() - t0;
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}

  if (exitResult === null) {
    child.kill('SIGKILL');
    assert.fail('Child process hung on SIGTERM past the 3s deadline!');
  }

  assert.ok(elapsedMs < 2000, `Child took ${elapsedMs}ms to exit, expected <2000ms`);
  assert.ok(
    exitResult.signal === 'SIGKILL' || exitResult.code === 137,
    `Child exited with ${exitResult.signal ?? exitResult.code}`,
  );
});
