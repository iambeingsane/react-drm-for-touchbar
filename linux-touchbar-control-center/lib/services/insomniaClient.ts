/**
 * Async JSON-lines client for the insomnia daemon's control socket
 * ($XDG_RUNTIME_DIR/insomnia.sock, 0600, owned by the desktop user — the bar
 * runs as root, which may connect). Every request is async with a hard
 * timeout and resolves `null` on ANY failure (no socket, refused, hung
 * daemon, garbage reply) — the bar's main thread must never block or crash
 * on Insomnia (hardening Phase 1 lesson).
 */
import net from 'node:net';
import path from 'node:path';
import { sessionRuntimeDir } from '@/lib/utils/sessionRuntime';

export interface InsomniaBattery {
  percent: number | null;
  charging: boolean;
  onAC: boolean;
}

export interface InsomniaStatus {
  ok: true;
  state: 'idle' | 'active';
  endsAt: number | null;
  remainingSec: number | null;
  battery: InsomniaBattery | null;
  tempC: number | null;
  powerSave: boolean;
  lastEnded?: { reason: string; at: number };
}

export type InsomniaReply = InsomniaStatus | { ok: false; error: string };

/** Test hook: the real path unless the harness overrides it. */
export function insomniaSocketPath(): string {
  return process.env.INSOMNIA_SOCKET || path.join(sessionRuntimeDir(), 'insomnia.sock');
}

function timeoutMs(): number {
  return Number(process.env.INSOMNIA_TIMEOUT_MS) || 1500;
}

function ask(request: Record<string, unknown>): Promise<InsomniaReply | null> {
  return new Promise(resolve => {
    const client = net.connect(insomniaSocketPath());
    let buf = '';
    let settled = false;
    const finish = (value: InsomniaReply | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs());
    client.on('error', () => finish(null)); // ENOENT / ECONNREFUSED / reset
    client.on('connect', () => {
      client.write(`${JSON.stringify(request)}\n`);
    });
    client.on('data', chunk => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        finish(JSON.parse(buf.slice(0, nl)));
      } catch {
        finish(null); // daemon sent garbage — treat as unreachable
      }
    });
  });
}

/** `null` = the daemon is not reachable (duration buttons grey out). */
export async function insomniaStatus(): Promise<InsomniaStatus | null> {
  const reply = await ask({ cmd: 'status' });
  return reply && reply.ok ? reply : null;
}

export async function insomniaStart(dur: string): Promise<InsomniaStatus | null> {
  const reply = await ask({ cmd: 'start', dur });
  return reply && reply.ok ? reply : null;
}

export async function insomniaStop(): Promise<InsomniaStatus | null> {
  const reply = await ask({ cmd: 'stop' });
  return reply && reply.ok ? reply : null;
}
