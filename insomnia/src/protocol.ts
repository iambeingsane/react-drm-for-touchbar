// Wire format: one JSON object per line, over the unix socket. Requests and
// replies are validated here so the daemon never trusts raw client input.

import type { EndedReason } from './session';
import type { BatteryReading } from './system';

export type Request =
  | { cmd: 'start'; dur: string }
  | { cmd: 'add'; dur: string }
  | { cmd: 'stop' }
  | { cmd: 'status' };

export type Reply =
  | {
      ok: true;
      state: 'idle' | 'active';
      endsAt: number | null;
      remainingSec: number | null;
      battery: BatteryReading | null;
      tempC: number | null;
      powerSave: boolean;
      lid?: 'closed' | 'open';
      locked?: boolean | null;
      suspendIn?: number | null;
      lidInhibitor?: boolean;
      /** Present while idle when a session has ended before — carries why. */
      lastEnded?: { reason: EndedReason; at: number };
    }
  | { ok: false; error: string };

export function encodeLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

export function parseRequest(line: string): Request {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    throw new Error('not valid JSON');
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('not a JSON object');
  }
  switch (obj.cmd) {
    case 'start':
    case 'add':
      if (typeof obj.dur !== 'string' || obj.dur.trim() === '') {
        throw new Error('missing dur (try 30m, 2h, 1h30m, 1d or forever)');
      }
      return { cmd: obj.cmd, dur: obj.dur };
    case 'stop':
    case 'status':
      return { cmd: obj.cmd };
    default:
      throw new Error(`unknown command: ${String(obj.cmd)}`);
  }
}
