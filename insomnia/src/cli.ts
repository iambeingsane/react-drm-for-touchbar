#!/usr/bin/env node
// insomnia CLI: talks one request to the daemon socket and prints the reply.
// Exit codes: 0 ok, 1 daemon not reachable, 2 usage error, 3 daemon said no.

import net from 'net';
import path from 'path';
import { encodeLine, parseRequest, type Request, type Reply } from './protocol';
import { parseDuration, formatRemaining } from './duration';
import { recover } from './recover';
import { RealSystem, type System } from './system';
import { Journal } from './journal';

const USAGE = `usage: insomnia start <dur> | add <dur> | stop | status [--json] | recover
  <dur>: 30m, 2h, 1h30m, 1d, forever`;

function socketPath(): string {
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (!runtimeDir) throw new Error('XDG_RUNTIME_DIR is not set');
  return path.join(runtimeDir, 'insomnia.sock');
}

function ask(req: Request): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const c = net.connect(socketPath());
    let buf = '';
    let connected = false;
    const timer = setTimeout(() => {
      c.destroy();
      reject(new Error('timed out talking to the insomnia daemon'));
    }, 3000);
    c.on('error', e => {
      clearTimeout(timer);
      const code = (e as any).code;
      if (!connected && (code === 'ENOENT' || code === 'ECONNREFUSED')) {
        reject(new Error('daemon is not running — start it with: systemctl --user start insomnia'));
      } else {
        reject(new Error(`cannot reach the daemon: ${e.message}`));
      }
    });
    c.on('connect', () => {
      connected = true;
      c.write(encodeLine(req));
    });
    c.on('data', d => {
      buf += d;
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      clearTimeout(timer);
      c.destroy();
      try {
        resolve(JSON.parse(buf.slice(0, nl)));
      } catch {
        reject(new Error('daemon sent a reply that was not valid JSON'));
      }
    });
  });
}

function clockAt(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function human(cmd: Request['cmd'], reply: Extract<Reply, { ok: true }>): string {
  const when = reply.state === 'active'
    ? reply.endsAt === null
      ? 'until stopped'
      : `${formatRemaining(reply.remainingSec ?? 0)} left (until ${clockAt(reply.endsAt)})`
    : null;
  const detail: string[] = [];
  if (reply.battery && reply.battery.percent !== null) {
    detail.push(`battery ${reply.battery.percent}%${reply.battery.onAC ? ' (AC)' : ''}`);
  }
  if (reply.tempC !== null) detail.push(`${Math.round(reply.tempC)}°C`);
  if (reply.powerSave) detail.push('power-save on');
  if (reply.lid) detail.push(`lid ${reply.lid}`);
  if (reply.locked !== null && reply.locked !== undefined) {
    detail.push(reply.locked ? 'locked' : 'unlocked');
  }
  if (reply.suspendIn !== null && reply.suspendIn !== undefined) {
    detail.push(`suspend in ${formatRemaining(reply.suspendIn)}`);
  }
  if (reply.lidInhibitor === false) {
    detail.push('lid inhibitor lost');
  }
  const suffix = detail.length > 0 ? ` — ${detail.join(', ')}` : '';
  switch (cmd) {
    case 'start':
    case 'add':
      return when
        ? `insomnia on — awake ${when}${suffix}`
        : 'insomnia off — nothing to stay awake for';
    case 'stop':
      return when ? `still awake ${when}${suffix}` : 'insomnia off — lid-close sleep restored';
    case 'status':
      return (when ?? (
        reply.lastEnded?.reason === 'lock-lost'
          ? 'insomnia off — could not keep the laptop awake (sleep lock refused)'
          : reply.lastEnded
            ? `idle (last session ended: ${reply.lastEnded.reason})`
            : 'idle'
      )) + suffix;
  }
}

export interface CliDeps {
  system?: System;
  journal?: Journal;
  ask?: (req: Request) => Promise<Reply>;
}

export async function main(argv: string[], deps?: CliDeps): Promise<number> {
  const json = argv.includes('--json');
  const args = argv.filter(a => a !== '--json');
  const [cmd, dur] = args;

  if (cmd === 'recover') {
    const log = (msg: string) => console.log(`insomnia-recover: ${msg}`);
    try {
      const sys = deps?.system ?? new RealSystem();
      const journal = deps?.journal ?? new Journal(Journal.defaultPath());
      const stats = recover(sys, journal, log);
      if (json) {
        console.log(JSON.stringify({ ok: true, stats }));
        return 0;
      }
      if (stats.restored === 0 && stats.killed === 0) {
        console.log('insomnia: nothing to recover — journal empty, no leftover inhibitors');
      }
      return 0;
    } catch (e: any) {
      if (json) {
        console.log(JSON.stringify({ ok: false, error: e && e.message ? e.message : String(e) }));
      } else {
        console.error(`insomnia: recovery failed: ${e && e.message ? e.message : e}`);
      }
      return 1;
    }
  }

  let req: Request;
  switch (cmd) {
    case 'start':
    case 'add':
      if (!dur) {
        console.error(USAGE);
        return 2;
      }
      try {
        parseDuration(dur);
      } catch (e: any) {
        console.error(`insomnia: ${e.message}`);
        return 2;
      }
      req = parseRequest(JSON.stringify({ cmd, dur }));
      break;
    case 'stop':
    case 'status':
      req = { cmd };
      break;
    default:
      console.error(USAGE);
      return 2;
  }

  let reply: Reply;
  const askFn = deps?.ask ?? ask;
  try {
    reply = await askFn(req);
  } catch (e: any) {
    console.error(`insomnia: ${e.message}`);
    return 1;
  }

  if (json) {
    console.log(JSON.stringify(reply));
    return reply.ok ? 0 : 3;
  }
  if (!reply.ok) {
    console.error(`insomnia: ${reply.error}`);
    return 3;
  }
  console.log(human(cmd!, reply));
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    err => {
      console.error(err && err.stack ? err.stack : String(err));
      process.exit(1);
    },
  );
}
