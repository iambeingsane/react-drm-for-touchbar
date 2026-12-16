import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createLogger } from 'react-drm';
import { findUserRuntimeDir } from './sessionRuntime';

const log = createLogger('dbus-bridge');

export interface BusOwnerInfo {
  socketPath: string;
  uid: number;
  gid: number;
}

export function parseBusAddressPath(address?: string): string | null {
  if (!address) return null;
  const match = address.match(/unix:(?:path|socket)=([^,;]+)/);
  return match ? match[1] : null;
}

export function resolveSessionBusOwner(
  envAddress: string | undefined = process.env.DBUS_SESSION_BUS_ADDRESS,
  statFn: (p: string) => { uid: number; gid: number } = fs.statSync,
  existsFn: (p: string) => boolean = fs.existsSync,
): BusOwnerInfo | null {
  const candidateFromEnv = parseBusAddressPath(envAddress);
  const candidates: string[] = [];

  if (candidateFromEnv) {
    candidates.push(candidateFromEnv);
  }

  const userRuntime = findUserRuntimeDir();
  if (userRuntime) {
    candidates.push(path.join(userRuntime, 'bus'));
  }

  for (const candidate of candidates) {
    try {
      if (existsFn(candidate)) {
        const stat = statFn(candidate);
        if (stat.uid > 0) {
          return { socketPath: candidate, uid: stat.uid, gid: stat.gid };
        }
      }
    } catch {
      // ignore stat errors and try next candidate
    }
  }

  return null;
}

export function getProxySocketPath(ownerUid: number): string {
  return `/run/user/${ownerUid}/touchbar-session-bus-proxy.sock`;
}

export const FORWARDER_SCRIPT = `
const net = require('net');
const fs = require('fs');

const upstreamPath = process.argv[1];
const proxyPath = process.argv[2];
const targetUid = parseInt(process.argv[3], 10);
const targetUidHex = Buffer.from(targetUid.toString(), 'ascii').toString('hex');

try { fs.unlinkSync(proxyPath); } catch {}

const server = net.createServer((client) => {
  const upstream = net.createConnection(upstreamPath);
  let handshaked = false;
  let clientBuffer = Buffer.alloc(0);

  client.on('data', (chunk) => {
    if (!handshaked) {
      clientBuffer = Buffer.concat([clientBuffer, chunk]);
      const idx = clientBuffer.indexOf('\\r\\n');
      if (idx !== -1) {
        handshaked = true;
        const line = clientBuffer.subarray(0, idx).toString('ascii');
        const rest = clientBuffer.subarray(idx + 2);
        const rewritten = line.replace(/AUTH EXTERNAL( [0-9a-fA-F]*)?/, 'AUTH EXTERNAL ' + targetUidHex);
        upstream.write(rewritten + '\\r\\n');
        if (rest.length > 0) upstream.write(rest);
        clientBuffer = null;
        return;
      }
      return;
    }
    upstream.write(chunk);
  });

  upstream.on('data', (chunk) => {
    client.write(chunk);
  });

  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
});

server.on('error', (err) => {
  process.stderr.write(err.message + '\\n');
  process.exit(1);
});

server.listen(proxyPath, () => {
  try { fs.chmodSync(proxyPath, 0o600); } catch {}
  process.stdout.write('READY\\n');
});

function cleanup() {
  server.close();
  try { fs.unlinkSync(proxyPath); } catch {}
  process.exit(0);
}

process.on('SIGTERM', cleanup);
process.on('SIGINT', cleanup);
process.stdin.on('end', cleanup);
process.stdin.resume();
`;

let activeBridge: {
  child: ChildProcess;
  busAddress: string;
  proxyPath: string;
} | null = null;

let lastStartTime = 0;
let backoffDelayMs = 1000;

const defaultSleepBuf = new SharedArrayBuffer(4);
const defaultSleepInt32 = new Int32Array(defaultSleepBuf);

function defaultSleep(ms: number): void {
  Atomics.wait(defaultSleepInt32, 0, 0, ms);
}

export interface SessionBusBridgeDeps {
  getUid?: () => number | undefined;
  resolveOwner?: () => BusOwnerInfo | null;
  spawnChild?: (cmd: string, args: string[], options: SpawnOptions) => ChildProcess;
  now?: () => number;
  waitMs?: (ms: number) => void;
  checkFileExists?: (p: string) => boolean;
}

export function getOrStartSessionBusBridge(deps?: SessionBusBridgeDeps): string | null {
  const getUid = deps?.getUid ?? (() => process.getuid?.());
  if (getUid() !== 0) {
    return null;
  }

  const checkFileExists = deps?.checkFileExists ?? fs.existsSync;
  if (
    activeBridge &&
    activeBridge.child.exitCode === null &&
    !activeBridge.child.killed &&
    checkFileExists(activeBridge.proxyPath)
  ) {
    return activeBridge.busAddress;
  }

  const now = deps?.now ?? Date.now;
  const currentTime = now();
  if (currentTime - lastStartTime < backoffDelayMs) {
    log.warn(`session bus bridge restarting too quickly; backing off for ${backoffDelayMs}ms`);
    return null;
  }

  const resolveOwner = deps?.resolveOwner ?? (() => resolveSessionBusOwner());
  const owner = resolveOwner();
  if (!owner || owner.uid === 0) {
    log.warn('no desktop user session bus found to bridge to');
    return null;
  }

  const proxyPath = getProxySocketPath(owner.uid);
  const spawnFn = deps?.spawnChild ?? spawn;
  const waitMs = deps?.waitMs ?? defaultSleep;

  lastStartTime = currentTime;
  const startTime = currentTime;

  const spawnOpts: SpawnOptions = {
    stdio: ['pipe', 'pipe', 'pipe'],
  };
  if (process.getuid?.() === 0) {
    spawnOpts.uid = owner.uid;
    spawnOpts.gid = owner.gid;
  }

  let child: ChildProcess;
  try {
    child = spawnFn(
      process.execPath,
      ['-e', FORWARDER_SCRIPT, owner.socketPath, proxyPath, String(owner.uid)],
      spawnOpts,
    );
  } catch (err) {
    log.error('failed to spawn session bus bridge:', err instanceof Error ? err.message : err);
    return null;
  }

  child.on('exit', (code, signal) => {
    log.info(`session bus bridge child exited (code ${code}, signal ${signal})`);
    if (activeBridge?.child === child) {
      activeBridge = null;
    }
    const uptime = now() - startTime;
    if (uptime < 5000) {
      backoffDelayMs = Math.min(backoffDelayMs * 2, 16000);
    } else {
      backoffDelayMs = 1000;
    }
  });

  const timeoutMs = 2000;
  const t0 = now();
  while (!checkFileExists(proxyPath) && now() - t0 < timeoutMs) {
    if (child.exitCode !== null) break;
    waitMs(10);
  }

  if (!checkFileExists(proxyPath) || child.exitCode !== null) {
    log.warn(`session bus bridge failed to start (exitCode=${child.exitCode})`);
    try {
      child.kill('SIGTERM');
    } catch {
      // child already dead
    }
    return null;
  }

  activeBridge = {
    child,
    busAddress: `unix:path=${proxyPath}`,
    proxyPath,
  };

  return activeBridge.busAddress;
}

export function stopSessionBusBridge(): void {
  if (activeBridge) {
    try {
      activeBridge.child.kill('SIGTERM');
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(activeBridge.proxyPath);
    } catch {
      // ignore
    }
    activeBridge = null;
  }
}

export function resetBridgeStateForTests(): void {
  stopSessionBusBridge();
  lastStartTime = 0;
  backoffDelayMs = 1000;
}

// Ensure cleanup on parent process exit
process.once('exit', stopSessionBusBridge);
