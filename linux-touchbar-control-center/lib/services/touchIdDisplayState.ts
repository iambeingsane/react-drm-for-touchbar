import {
  DISPLAY_DWELL_MS, DISPLAY_WINDOW_AFTER_PROMPT_NS, readRootDisplaySnapshot, TouchIdVerdictPresentation,
} from './touchIdVerifiedDisplay';
import type { DisplaySnapshot } from './touchIdVerifiedDisplay';

export type TouchIdPresentationState = 'idle' | 'waiting' | 'pending' | 'matched' | 'failed';
const DISPLAY_WINDOW_MS = Number(DISPLAY_WINDOW_AFTER_PROMPT_NS / 1_000_000n);

/** Owns display-only timers; an absent consented publisher means neutral UI. */
export function createTouchIdDisplay(
  publish: (value: TouchIdPresentationState) => void,
  read: () => Promise<DisplaySnapshot | null> = readRootDisplaySnapshot,
  now: () => bigint = process.hrtime.bigint,
) {
  const presentation = new TouchIdVerdictPresentation();
  let current: TouchIdPresentationState = 'idle';
  let waiting = false;
  let session: string | null = null;
  let sawSession = false;
  let armed = false;
  let tail = 0n;
  let receivedVerdict = false;
  let pendingExpiry: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let stopped = false;
  let sampling = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  let expire: ReturnType<typeof setTimeout> | undefined;

  function draw() {
    if (stopped) return;
    const stamp = now();
    const verdict = presentation.visible(stamp);
    const value = verdict === 'match' ? 'matched' : verdict === 'no-match' ? 'failed'
      : waiting ? 'waiting' : !receivedVerdict && stamp < tail ? 'pending' : 'idle';
    if (current !== value) {
      current = value;
      publish(value);
    }
  }

  function canRead() {
    return !stopped && session !== null && armed && (waiting || now() < tail);
  }

  function schedule(ms = 100) {
    if (next || sampling || !canRead()) return;
    next = setTimeout(() => {
      next = undefined;
      void sample();
    }, ms);
    next.unref?.();
  }

  async function sample() {
    if (sampling || !canRead()) return;
    sampling = true;
    const token = generation;
    try {
      const snapshot = await read();
      if (generation !== token || !canRead()) return;
      if (presentation.accept(snapshot, now())) {
        receivedVerdict = true;
        clearTimeout(expire);
        expire = setTimeout(draw, DISPLAY_DWELL_MS + 1);
        expire.unref?.();
        draw();
      }
    } catch {
      // A reader error cannot turn waiting into a failure or persist a verdict.
      if (generation === token) {
        presentation.reset();
        draw();
      }
    } finally {
      sampling = false;
      schedule();
    }
  }

  function reset(hide: boolean) {
    generation++;
    presentation.reset();
    armed = false;
    if (hide) waiting = false;
    tail = 0n;
    receivedVerdict = false;
    clearTimeout(pendingExpiry);
    pendingExpiry = undefined;
    clearTimeout(next);
    next = undefined;
    clearTimeout(expire);
    expire = undefined;
    draw();
  }

  return {
    prompt(value: boolean) {
      if (stopped || value === waiting) return;
      waiting = value;
      const stamp = now();
      if (value) {
        generation++;
        receivedVerdict = false;
        clearTimeout(pendingExpiry);
        pendingExpiry = undefined;
        clearTimeout(expire);
        expire = undefined;
      }
      if (session !== null && (value || armed)) {
        armed = true;
        presentation.promptChanged(value, stamp);
        tail = value ? 0n : stamp + DISPLAY_WINDOW_AFTER_PROMPT_NS;
        if (!value) {
          // A contact is not a verdict. Keep the neutral pill mounted only
          // within the existing read window, then dismiss it if no result arrives.
          pendingExpiry = setTimeout(() => {
            pendingExpiry = undefined;
            tail = 0n;
            draw();
          }, DISPLAY_WINDOW_MS);
          pendingExpiry.unref?.();
        }
        schedule(0);
      }
      draw();
    },
    sessionChanged(value: string | null) {
      if (stopped || value === session) return;
      const armInitialPrompt = value !== null && !sawSession && waiting;
      session = value;
      sawSession ||= value !== null;
      reset(false); // never accept a verdict carried over from an old login
      if (armInitialPrompt) {
        // Initial logind resolution can arrive after an already visible prompt.
        // Accept only results newer than that identity confirmation.
        armed = true;
        presentation.promptChanged(true, now());
        schedule(0);
      }
    },
    sourceReset() { if (!stopped) reset(true); },
    stop() { stopped = true; reset(true); },
  };
}
