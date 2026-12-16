/**
 * Polls the insomnia daemon's status every 5 s while a component (the eye
 * button or the Insomnia layer) is mounted. Async with a 1.5 s timeout inside
 * the client — never blocks the bar's main thread. `null` = daemon not
 * running (duration buttons grey out, Bar off still works).
 */
import { useEffect, useState } from 'react';
import { insomniaStatus, type InsomniaStatus } from '@/lib/services/insomniaClient';

const POLL_MS = 5000;

export function useInsomniaStatus(): InsomniaStatus | null {
  const [status, setStatus] = useState<InsomniaStatus | null>(null);
  useEffect(() => {
    let alive = true;
    const poll = (): void => {
      insomniaStatus().then(s => {
        if (alive) setStatus(s);
      });
    };
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return status;
}

/** H:MM:SS countdown from the daemon's endsAt; null when not a timed session. */
export function formatCountdown(endsAt: number | null, now: number): string | null {
  if (endsAt === null) return null;
  const totalSec = Math.max(0, Math.ceil((endsAt - now) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
