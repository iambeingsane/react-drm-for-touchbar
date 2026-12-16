// Durations: "30m", "2h", "1h30m", "1d2h3m4s", "forever". Anything else is
// rejected — a bare number has no unit and is not accepted.

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const DURATION_RE = /^(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;

/** Parse a duration to milliseconds; `forever` parses to null. Throws on garbage. */
export function parseDuration(input: string): number | null {
  const s = input.trim();
  if (s === 'forever') return null;
  const m = DURATION_RE.exec(s);
  if (!m || m[0] === '') {
    throw new Error(`invalid duration: ${JSON.stringify(input)} (try 30m, 2h, 1h30m, 1d or forever)`);
  }
  const d = m[1] ? parseInt(m[1], 10) : 0;
  const h = m[2] ? parseInt(m[2], 10) : 0;
  const min = m[3] ? parseInt(m[3], 10) : 0;
  const sec = m[4] ? parseInt(m[4], 10) : 0;
  const totalSec = ((d * 24 + h) * 60 + min) * 60 + sec;
  if (totalSec === 0) {
    throw new Error(`invalid duration: ${JSON.stringify(input)} (must be longer than zero)`);
  }
  return totalSec * SECOND;
}

/** Whole seconds as H:MM:SS (hours run past 24 for multi-day sessions). */
export function formatRemaining(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}
