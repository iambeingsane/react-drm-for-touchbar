import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { insomniaStatus, insomniaStart, insomniaStop } from '../lib/services/insomniaClient';

async function withFakeDaemon(respond?: (line: string) => string | null, fn: (sockPath: string) => Promise<void>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-client-'));
  const sockPath = path.join(dir, 'insomnia.sock');
  const server = net.createServer(c => {
    let buf = '';
    c.on('data', d => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const reply = respond ? respond(buf.slice(0, nl)) : buf.slice(0, nl);
      if (reply !== null) c.write(`${reply}\n`);
    });
    c.on('error', () => { /* client hung up */ });
  });
  await new Promise<void>(res => server.listen(sockPath, () => res()));
  const prevSock = process.env.INSOMNIA_SOCKET;
  const prevTimeout = process.env.INSOMNIA_TIMEOUT_MS;
  process.env.INSOMNIA_SOCKET = sockPath;
  try {
    await fn(sockPath);
  } finally {
    if (prevSock === undefined) delete process.env.INSOMNIA_SOCKET; else process.env.INSOMNIA_SOCKET = prevSock;
    if (prevTimeout === undefined) delete process.env.INSOMNIA_TIMEOUT_MS; else process.env.INSOMNIA_TIMEOUT_MS = prevTimeout;
    await new Promise<void>(res => server.close(() => res()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const ACTIVE = JSON.stringify({
  ok: true, state: 'active', endsAt: 123, remainingSec: 119,
  battery: { percent: 50, charging: false, onAC: false }, tempC: 50, powerSave: false,
});

test('status/start/stop round-trip against a fake daemon', async () => {
  await withFakeDaemon(() => ACTIVE, async () => {
    const st = await insomniaStatus();
    assert.equal(st?.state, 'active');
    assert.equal(st?.remainingSec, 119);
    assert.deepEqual(st?.battery, { percent: 50, charging: false, onAC: false });
    const started = await insomniaStart('2h');
    assert.equal(started?.ok, true);
    const stopped = await insomniaStop();
    assert.equal(stopped?.ok, true);
  });
});

test('a hung daemon times out to null (never blocks the bar thread)', async () => {
  await withFakeDaemon(() => null, async () => { // accept, never reply
    process.env.INSOMNIA_TIMEOUT_MS = '200';
    const t0 = performance.now();
    const st = await insomniaStatus();
    const ms = performance.now() - t0;
    assert.equal(st, null);
    assert.ok(ms < 1500, `timeout took ${ms.toFixed(0)}ms`);
  });
});

test('no daemon → null (ECONNREFUSED / ENOENT)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-client-'));
  process.env.INSOMNIA_SOCKET = path.join(dir, 'missing.sock');
  process.env.INSOMNIA_TIMEOUT_MS = '300';
  try {
    assert.equal(await insomniaStatus(), null);
    assert.equal(await insomniaStart('2h'), null);
    assert.equal(await insomniaStop(), null);
  } finally {
    delete process.env.INSOMNIA_SOCKET;
    delete process.env.INSOMNIA_TIMEOUT_MS;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a garbage reply resolves to null instead of throwing', async () => {
  await withFakeDaemon(() => 'this is not json', async () => {
    assert.equal(await insomniaStatus(), null);
  });
});

test('an error reply (ok:false) resolves to null — the button just greys out', async () => {
  await withFakeDaemon(() => JSON.stringify({ ok: false, error: 'nope' }), async () => {
    assert.equal(await insomniaStatus(), null);
  });
});
