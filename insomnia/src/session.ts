// Pure session state machine: idle | active{endsAt | forever}. Holds exactly
// one inhibitor while active and releases it on stop or expiry. No I/O here
// beyond the injected System — journal and socket live in other modules.

import { EventEmitter } from 'events';
import type { System, Inhibitor } from './system';

export type SessionState = 'idle' | 'active';
export type EndedReason = 'timeout' | 'stopped' | 'lock-lost' | 'battery-low' | 'too-hot' | 'crashed';

/** How many consecutive ticks may find the lock dead before the session gives
 *  up. Staying "active" without a lock would tell the user the laptop is
 *  protected when a lid close would suspend it — worse than ending. */
const LOCK_LOST_LIMIT = 3;

export interface Snapshot {
  state: SessionState;
  /** ms epoch when the session ends, or null while idle or forever. */
  endsAt: number | null;
  remainingSec: number | null;
}

export interface SessionEvents {
  started: { endsAt: number | null };
  extended: { endsAt: number | null };
  /** Fired just BEFORE the inhibitor is released on an ending session — the
   *  hook where lid actions are undone, so restore runs while the lock (and
   *  the session) technically still exists. */
  ending: { reason: EndedReason };
  ended: { reason: EndedReason };
  /** A dead inhibitor was found on a tick; streak counts consecutive dead
   *  ticks, why is the lock's own reason (stderr tail) when known. */
  locklost: { streak: number; why: string | null };
  /** The replacement lock survived a tick — re-acquisition actually worked. */
  reacquired: Record<string, never>;
}

export class Session extends EventEmitter {
  private sys: System;
  private inhibitor: Inhibitor | null = null;
  private endsAt: number | null = null;
  private deadStreak = 0;
  private lastLockError: string | null = null;

  constructor(sys: System) {
    super();
    this.sys = sys;
  }

  on<K extends keyof SessionEvents>(event: K, listener: (payload: SessionEvents[K]) => void): this {
    return super.on(event, listener);
  }

  emit<K extends keyof SessionEvents>(event: K, payload: SessionEvents[K]): boolean {
    return super.emit(event, payload);
  }

  /** Begin a session; null means forever. While already active, this replaces
   *  the end time and keeps the inhibitor already held — unless that one is
   *  dead, in which case it is replaced rather than reused. */
  start(durMs: number | null): void {
    if (this.inhibitor !== null && !this.inhibitor.alive()) {
      this.inhibitor = this.sys.inhibit(); // never reuse a dead lock
    }
    if (this.inhibitor === null) this.inhibitor = this.sys.inhibit();
    this.deadStreak = 0;
    this.lastLockError = null;
    this.endsAt = durMs === null ? null : this.sys.now() + durMs;
    this.emit('started', { endsAt: this.endsAt });
  }

  add(durMs: number): void {
    if (this.inhibitor === null) throw new Error('not active (nothing to extend)');
    if (this.endsAt !== null) this.endsAt += durMs;
    this.emit('extended', { endsAt: this.endsAt });
  }

  /** End the session; the reason defaults to 'stopped' but the safety rules
   *  also end sessions as 'battery-low' or 'too-hot'. */
  stop(reason: EndedReason = 'stopped'): void {
    if (this.inhibitor === null) return;
    this.emit('ending', { reason });
    this.releaseInhibitor();
    this.emit('ended', { reason });
  }

  tick(now: number): void {
    if (this.inhibitor === null) return;
    // Expiry first: an expired session must release, not re-acquire.
    if (this.endsAt !== null && now >= this.endsAt) {
      this.emit('ending', { reason: 'timeout' });
      this.releaseInhibitor();
      this.emit('ended', { reason: 'timeout' });
      return;
    }
    if (this.inhibitor.alive()) {
      // Only now is a previous re-acquisition confirmed — announcing it
      // earlier would claim a lock that does not exist.
      if (this.deadStreak > 0) {
        this.deadStreak = 0;
        this.emit('reacquired', {});
      }
      return;
    }
    // The inhibitor is a child process and can die behind our back (SIGKILL,
    // crash, or it refuses to run at all). Count consecutive dead ticks; give
    // up after LOCK_LOST_LIMIT rather than loop claiming protection.
    this.deadStreak += 1;
    const why = this.inhibitor.why();
    if (why !== null) this.lastLockError = why;
    this.emit('locklost', { streak: this.deadStreak, why: this.lastLockError });
    if (this.deadStreak >= LOCK_LOST_LIMIT) {
      this.emit('ending', { reason: 'lock-lost' });
      this.releaseInhibitor();
      this.emit('ended', { reason: 'lock-lost' });
      return;
    }
    try {
      this.inhibitor = this.sys.inhibit();
    } catch (e: any) {
      // Acquisition failed outright; keep the dead one so the next tick
      // counts as another failure and the streak still reaches the limit.
      this.lastLockError = e && e.message ? e.message : String(e);
    }
  }

  snapshot(): Snapshot {
    if (this.inhibitor === null) return { state: 'idle', endsAt: null, remainingSec: null };
    const remainingSec = this.endsAt === null
      ? null
      : Math.max(0, Math.ceil((this.endsAt - this.sys.now()) / 1000));
    return { state: 'active', endsAt: this.endsAt, remainingSec };
  }

  private releaseInhibitor(): void {
    this.inhibitor?.release();
    this.inhibitor = null;
    this.endsAt = null;
    this.deadStreak = 0;
  }
}
