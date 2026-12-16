// Lid-closed power saving. apply() runs when the lid closes during a session:
// for each enabled action it reads the current value, JOURNALS IT, and only
// then changes it — so an interrupted run can always be replayed back to the
// exact previous state. restore() replays the journal in reverse, removing
// each entry only after it has been restored.

import type { Journal, JournalEntry } from './journal';
import type { LidActionsConfig } from './config';
import type { System } from './system';

export type LogFn = (msg: string) => void;

export function apply(cfg: LidActionsConfig, sys: System, journal: Journal, log: LogFn = () => {}): void {
  if (cfg.displayOff) {
    // niri has no readable power state, so the journal entry means "we turned
    // it off; turn it back on" rather than a previous value.
    try {
      journal.append({ kind: 'display' });
      sys.displayPower(false);
    } catch (e: any) {
      log(`display off failed: ${e && e.message ? e.message : e}`);
    }
  }

  if (cfg.keyboardLightOff) {
    try {
      const cur = sys.kbdLight();
      if (cur !== null && cur !== 0) {
        journal.append({ kind: 'kbd', value: cur });
        sys.setKbdLight(0);
      }
    } catch (e: any) {
      log(`keyboard light off failed: ${e && e.message ? e.message : e}`);
    }
  }

  if (cfg.mute) {
    try {
      const cur = sys.muted();
      if (cur === false) {
        journal.append({ kind: 'mute', value: false });
        sys.setMuted(true);
      }
      // already muted or state unknown → journal nothing, change nothing
    } catch (e: any) {
      log(`mute failed: ${e && e.message ? e.message : e}`);
    }
  }

  const names = (cfg.freezeApps ?? []).map(n => n.toLowerCase()).filter(n => n !== '');
  if (names.length > 0) {
    let pids: number[] = [];
    try {
      pids = sys.findProcs(names);
    } catch (e: any) {
      log(`process scan failed: ${e && e.message ? e.message : e}`);
    }
    for (const pid of pids) {
      try {
        const startTime = sys.procStartTime(pid);
        if (startTime === null) continue; // gone between scan and now
        journal.append({ kind: 'frozen', pid, startTime });
        sys.signal(pid, 'SIGSTOP');
      } catch (e: any) {
        log(`cannot freeze pid ${pid}: ${e && e.message ? e.message : e}`);
      }
    }
  }
}

const OUR_KINDS = new Set(['display', 'kbd', 'mute', 'frozen', 'powersave']);

export function restore(sys: System, journal: Journal, log: LogFn = () => {}): void {
  const entries = journal.readAll();
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!OUR_KINDS.has(String(e.kind))) continue; // not ours — leave it alone
    if (!undoEntry(e, sys, log)) continue; // failed — keep the entry for the next restore
    journal.remove(x => x.kind === e.kind && x.pid === e.pid && x.startTime === e.startTime && x.value === e.value);
  }
}

/** Undo one journal entry. Returns true when the undo is done (or the target
 *  is provably gone); false on a failed action — the entry stays for a retry. */
function undoEntry(e: JournalEntry, sys: System, log: LogFn): boolean {
  switch (e.kind) {
    case 'display':
      try {
        sys.displayPower(true);
      } catch (err: any) {
        log(`display on failed, entry kept: ${err && err.message ? err.message : err}`);
        return false;
      }
      return true;
    case 'kbd':
      try {
        sys.setKbdLight(Number(e.value));
      } catch (err: any) {
        log(`keyboard light restore failed, entry kept: ${err && err.message ? err.message : err}`);
        return false;
      }
      return true;
    case 'mute':
      try {
        sys.setMuted(Boolean(e.value));
      } catch (err: any) {
        log(`unmute failed, entry kept: ${err && err.message ? err.message : err}`);
        return false;
      }
      return true;
    case 'frozen': {
      const pid = Number(e.pid);
      const startTime = Number(e.startTime);
      if (sys.procStartTime(pid) !== startTime) {
        // pid gone or reused for another process — there is nothing left to
        // SIGCONT, and continuing an unknown process would be dangerous.
        return true;
      }
      try {
        sys.signal(pid, 'SIGCONT');
      } catch (err: any) {
        log(`SIGCONT ${pid} failed, entry kept: ${err && err.message ? err.message : err}`);
        return false;
      }
      return true;
    }
    case 'powersave':
      try {
        sys.powerRestore();
      } catch (err: any) {
        log(`CPU power mode restore failed, entry kept: ${err && err.message ? err.message : err}`);
        return false;
      }
      return true;
    default:
      return false;
  }
}
