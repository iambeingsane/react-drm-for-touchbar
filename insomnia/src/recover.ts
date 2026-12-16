// Crash recovery — journal replay only, no socket, no long-running process.
//
// Runs in two places (Phase 4):
//   1. at daemon startup, before the control socket opens, and
//   2. as the user unit's ExecStopPost, which runs even after SIGKILL.
//
// What recovery does and deliberately does NOT do:
// - Every journaled change (display, keyboard light, mute, frozen pids, CPU
//   power mode) is undone exactly once via the Phase 2/3 restore, and the
//   journal is emptied — including the stale `session` entry, whose owner is
//   gone.
// - Leftover `systemd-inhibit --who=insomnia` children (reparented to init
//   when the daemon was SIGKILLed) are terminated, own uid only.
// - CPU mode after a REBOOT: /run/insomnia-power.state lives on tmpfs and
//   vanishes with the reboot, so the kernel boots with its default governor.
//   That is intended — a stale journal's `powersave` entry then turns into a
//   harmless no-op restore (the helper exits 0 with no state file) and is
//   cleaned out of the journal.
// - Frozen apps after a reboot are gone with it; the pid-reuse start-time
//   guard from Phase 2 makes recovery skip those entries rather than SIGCONT
//   unknown processes.

import { RealSystem, type System } from './system';
import { Journal } from './journal';
import * as lidActions from './lidActions';

export type LogFn = (msg: string) => void;

/** Terminate leftover insomnia inhibitors (orphans from a killed daemon).
 *  Returns how many were found. */
export function killOrphanedInhibitors(sys: System, log: LogFn = () => {}): number {
  let killed = 0;
  for (const pid of sys.findInhibitors()) {
    try {
      sys.signal(pid, 'SIGTERM');
      killed += 1;
    } catch (e: any) {
      log(`cannot terminate leftover inhibitor ${pid}: ${e && e.message ? e.message : e}`);
    }
  }
  return killed;
}

export interface RecoverStats {
  restored: number;
  killed: number;
  /** A `session` journal entry was present: its daemon died mid-session.
   *  The session is NOT resumed (safe default) — callers surface this as
   *  lastEnded { reason: 'crashed' } so the user can see why the laptop
   *  stopped staying awake. */
  crashed: { startedAt: number } | null;
}

/** Replay the journal: undo every recorded change, drop the stale session
 *  entry, kill leftover inhibitors. Safe to run any number of times. */
export function recover(sys: System, journal: Journal, log: LogFn = () => {}): RecoverStats {
  const killed = killOrphanedInhibitors(sys, log);
  if (killed > 0) log(`terminated ${killed} leftover insomnia inhibitor(s)`);

  const entries = journal.readAll();
  const sessionEntry = entries.find(e => e.kind === 'session');
  const crashed = sessionEntry
    ? { startedAt: Number(sessionEntry.startedAt) || 0 }
    : null;
  const before = entries.length;
  lidActions.restore(sys, journal, log);
  journal.remove(e => e.kind === 'session'); // its owner is gone; nothing to undo
  const restored = before - journal.readAll().length;
  if (before > 0) log(`recovery: ${restored} journaled change(s) undone, journal empty`);

  // Fail safe (Phase 7): systemd-logind is purely event-driven and does not
  // re-evaluate an already-closed lid switch when an inhibitor is dropped
  // (logind-button.c button_dispatch). If no session was active and the lid is
  // closed, suspend now so a dead daemon does not leave a closed laptop awake.
  if (!crashed) {
    try {
      if (sys.lidClosed()) {
        log('lid is closed and no session was active — suspending system');
        sys.suspend();
      }
    } catch (e: any) {
      log(`recovery suspend failed: ${e && e.message ? e.message : e}`);
    }
  }

  return { restored, killed, crashed };
}

if (require.main === module) {
  const log = (msg: string) => console.log(`insomnia-recover: ${msg}`);
  try {
    recover(new RealSystem(), new Journal(Journal.defaultPath()), log);
    process.exit(0);
  } catch (e: any) {
    log(`recovery failed: ${e && e.stack ? e.stack : e}`);
    process.exit(1);
  }
}
