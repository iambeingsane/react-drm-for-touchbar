/** Presentation only. Imports no auth clients, never opens a D-Bus connection or starts a scan. */
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import type { Stats } from 'node:fs';

export const DISPLAY_DWELL_MS = 520;
const MAX_RECEIVE_AGE_MS = 300;
const MAX_RECEIVE_AGE_NS = 300_000_000n;
/** Observe only this bounded tail after placement clears the prompt. The
 * authoritative daemon result can follow physical contact by over one second. */
export const DISPLAY_WINDOW_AFTER_PROMPT_NS = 3_000_000_000n;
const RUNTIME_DIR = '/run/t2-touchid/workers';
const SNAPSHOT = RUNTIME_DIR + '/touchbar-verdict-v1.json';
const MAX_SIZE = 160;

export type CoarseVerdict = 'match' | 'no-match';
export type DisplaySnapshot = { result: CoarseVerdict; sequence: bigint };
type StatView = Pick<Stats, 'uid' | 'mode' | 'nlink' | 'size' | 'isDirectory' | 'isFile'>;

export function safeOwnerMode(item: StatView, kind: 'dir' | 'snapshot'): boolean {
  if (item.uid !== 0) return false;
  return kind === 'dir'
    ? item.isDirectory() && (item.mode & 0o7777) === 0o700
    : item.isFile() && (item.mode & 0o7777) === 0o600 && item.nlink === 1 && item.size > 0 && item.size <= MAX_SIZE;
}

export function parseDisplaySnapshot(raw: string, wallNow: number, monoNow: bigint): DisplaySnapshot | null {
  if (raw.length > MAX_SIZE) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || Object.keys(value).sort().join(',') !== 'result,seq_ns,v,wall_ms'
        || value.v !== 1 || (value.result !== 'match' && value.result !== 'no-match')
        || typeof value.seq_ns !== 'string' || !/^[1-9][0-9]{0,20}$/.test(value.seq_ns)
        || typeof value.wall_ms !== 'number' || !Number.isSafeInteger(value.wall_ms)) return null;
    const sequence = BigInt(value.seq_ns);
    const wallAge = wallNow - value.wall_ms;
    const monoAge = monoNow - sequence;
    if (wallAge < 0 || wallAge > MAX_RECEIVE_AGE_MS || monoAge < 0n || monoAge > MAX_RECEIVE_AGE_NS) return null;
    return { result: value.result, sequence };
  } catch {
    return null;
  }
}

/** Only the already-root renderer may sample this fixed, transient file. */
export async function readRootDisplaySnapshot(): Promise<DisplaySnapshot | null> {
  if (process.env.REACT_DRM_BACKEND === 'preview' || process.geteuid?.() !== 0) return null;
  try {
    const dir = await lstat(RUNTIME_DIR);
    if (!safeOwnerMode(dir, 'dir')) return null;
    const handle = await open(SNAPSHOT, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = await handle.stat();
      if (!safeOwnerMode(file, 'snapshot')) return null;
      const buffer = Buffer.alloc(MAX_SIZE + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const nowDir = await lstat(RUNTIME_DIR);
      if (!safeOwnerMode(nowDir, 'dir') || dir.dev !== nowDir.dev || dir.ino !== nowDir.ino
          || bytesRead !== file.size || bytesRead > MAX_SIZE) return null;
      return parseDisplaySnapshot(buffer.toString('ascii', 0, bytesRead), Date.now(), process.hrtime.bigint());
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

/** A verdict is accepted once and only for a locally observed, recent prompt. */
export class TouchIdVerdictPresentation {
  #promptAt: bigint | null = null;
  #promptEndedAt: bigint | null = null;
  #lastSequence = 0n;
  #shown: { result: CoarseVerdict; until: bigint } | null = null;

  promptChanged(waiting: boolean, now: bigint): void {
    if (waiting && (this.#promptAt === null || this.#promptEndedAt !== null)) {
      this.#promptAt = now;
      this.#promptEndedAt = null;
      this.#shown = null;
    } else if (!waiting && this.#promptAt !== null && this.#promptEndedAt === null) {
      this.#promptEndedAt = now;
    }
  }

  accept(sample: DisplaySnapshot | null, now: bigint): boolean {
    if (!sample || this.#promptAt === null || sample.sequence < this.#promptAt
        || sample.sequence <= this.#lastSequence || sample.sequence > now
        || now - sample.sequence > MAX_RECEIVE_AGE_NS
        || (this.#promptEndedAt !== null && now - this.#promptEndedAt > DISPLAY_WINDOW_AFTER_PROMPT_NS)) return false;
    this.#lastSequence = sample.sequence;
    this.#shown = { result: sample.result, until: now + BigInt(DISPLAY_DWELL_MS) * 1_000_000n };
    return true;
  }

  visible(now: bigint): CoarseVerdict | null {
    if (this.#shown && now >= this.#shown.until) this.#shown = null;
    return this.#shown?.result ?? null;
  }

  reset(): void {
    // Retain replay high-water mark across daemon/seat loss.
    this.#promptAt = this.#promptEndedAt = null;
    this.#shown = null;
  }
}
