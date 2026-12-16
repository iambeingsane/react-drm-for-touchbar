// Everything the daemon does to the real machine funnels through this
// interface, so every rule can be tested against a fake — tests never spawn
// systemd-inhibit, freeze apps, mute audio or change brightness.

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { spawn, type ChildProcess } from 'child_process';

export interface Inhibitor {
  release(): void;
  alive(): boolean;
  /** Why the lock is gone — null while alive; after an uncommanded death, a
   *  short human-readable reason (the child's stderr tail). */
  why(): string | null;
}

export interface System {
  /** Take the lid/sleep/idle inhibit lock. One call per acquisition. */
  inhibit(): Inhibitor;
  /** Wall clock in ms — injectable so tests control time. */
  now(): number;

  // --- Phase 2: lid-closed power saving ---------------------------------
  /** True while the physical lid is closed; false when open or unreadable. */
  lidClosed(): boolean;
  /** niri monitor power. */
  displayPower(on: boolean): void;
  /** Keyboard backlight brightness; null when it cannot be read. */
  kbdLight(): number | null;
  setKbdLight(n: number): void;
  /** Default sink mute state; null when it cannot be determined (hung or
   *  missing wpctl) — callers must not change what they cannot read. */
  muted(): boolean | null;
  setMuted(muted: boolean): void;
  /** PIDs of processes owned by the current user whose name matches one of
   *  `names` (case-insensitive), minus the hard-coded deny list. */
  findProcs(names: string[]): number[];
  /** /proc/<pid>/stat field 22 (process start time) — the pid-reuse guard;
   *  null when the process is gone. */
  procStartTime(pid: number): number | null;
  signal(pid: number, sig: 'SIGSTOP' | 'SIGCONT' | 'SIGTERM'): void;

  // --- Phase 3: battery, heat, CPU power mode ----------------------------
  /** Battery + AC status; percent null when no readable battery. */
  battery(): BatteryReading;
  /** CPU package temperature in °C; null when unreadable. */
  packageTempC(): number | null;
  /** sudo -n insomnia-power save — throws when the helper is unavailable;
   *  the caller logs once and carries on without power saving. */
  powerSave(): void;
  powerRestore(): void;

  // --- Phase 4: crash recovery -------------------------------------------
  /** PIDs of leftover `systemd-inhibit --who=insomnia` processes owned by the
   *  current user — orphans from a crashed daemon. */
  findInhibitors(): number[];

  // --- Phase 7: lid lock & delayed suspend --------------------------------
  /** Take the permanent handle-lid-switch block inhibitor. */
  inhibitLid(why?: string): Inhibitor;
  /** Lock the screen via DankMaterialShell (`dms ipc call lock lock`). */
  lock(): void;
  /** Check if the screen is currently locked (`dms ipc call lock isLocked`). */
  isLocked(): boolean | null;
  /** Suspend the machine (`systemctl suspend`). */
  suspend(): void;
}

export interface BatteryReading {
  percent: number | null;
  charging: boolean;
  onAC: boolean;
}

// Upper bound for any external helper command. A hung WirePlumber or niri
// must not stall the daemon's tick (hardening Phase 1 lesson).
const EXEC_TIMEOUT_MS = Number(process.env.INSOMNIA_EXEC_TIMEOUT_MS) || 1500;

function execQuick(cmd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync(cmd, args, {
    timeout: EXEC_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    env: env ?? process.env,
  });
}

// Processes that must never be frozen, whoever asks. Anything with pid ≤ 2 or
// the daemon's own pid is excluded separately (pids, not names).
export const DENIED_PROC_NAMES = new Set([
  'niri', 'sway', 'hyprland',
  'pipewire', 'wireplumber', 'pulseaudio',
  'systemd', 'systemd-logind', 'systemd-journald', 'systemd-udevd',
  'sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh',
  'sudo', 'doas', 'su',
]);

export interface ProcEntry {
  pid: number;
  name: string; // comm, lowercased
  uid: number;
  /** Parent pid, from /proc/<pid>/stat field 4; absent = treated as a child
   *  of init (only reachable as a match root). */
  ppid?: number;
}

/** Everything EXCEPT the name check: pid bounds, the daemon itself, the
 *  caller's uid, the hard-coded deny list. */
export function isSafeToFreeze(proc: ProcEntry, selfPid: number, uid: number): boolean {
  if (proc.pid <= 2) return false;
  if (proc.pid === selfPid) return false;
  if (proc.uid !== uid) return false;
  if (DENIED_PROC_NAMES.has(proc.name)) return false;
  return true;
}

/** Pure filter used by findProcs, unit-tested without touching /proc: only
 *  the given names, only the caller's uid, never the daemon itself, never
 *  anything on the deny list, never pid ≤ 2. */
export function isFreezable(proc: ProcEntry, names: Set<string>, selfPid: number, uid: number): boolean {
  return isSafeToFreeze(proc, selfPid, uid) && names.has(proc.name.toLowerCase());
}

/** Expand name matches to whole process trees (Claude's Phase 2b finding:
 *  a browser or Electron app's children do the work — freezing the parent
 *  alone saves almost nothing).
 *
 *  Rules, per the plan: every descendant of a matched process is included
 *  when it is safe to freeze (own uid, not deny-listed, pid > 2, not the
 *  daemon) — a descendant that fails the filter is skipped WITHOUT cutting
 *  off its own subtree. Name matching is required only for the roots.
 *  Output order is children before parents (freeze order; restore replays
 *  in reverse). Pids are deduplicated across overlapping matches, and
 *  parent/child cycles cannot loop. */
export function selectProcTree(entries: ProcEntry[], names: Set<string>, selfPid: number, uid: number): number[] {
  const sorted = [...entries].sort((a, b) => a.pid - b.pid);
  const byPid = new Map(sorted.map(e => [e.pid, e]));
  const children = new Map<number, number[]>();
  for (const e of sorted) {
    const ppid = e.ppid ?? 1;
    if (ppid === e.pid) continue; // self-parented — not anyone's child
    const list = children.get(ppid);
    if (list) list.push(e.pid);
    else children.set(ppid, [e.pid]);
  }

  const result: number[] = [];
  const emitted = new Set<number>();
  const walk = (pid: number, ancestors: Set<number>): void => {
    if (emitted.has(pid) || ancestors.has(pid)) return; // cycle / duplicate
    ancestors.add(pid);
    for (const child of children.get(pid) ?? []) walk(child, ancestors);
    ancestors.delete(pid);
    const entry = byPid.get(pid);
    if (entry && isSafeToFreeze(entry, selfPid, uid)) {
      emitted.add(pid);
      result.push(pid);
    }
  };

  for (const e of sorted) {
    if (emitted.has(e.pid)) continue;
    if (!names.has(e.name.toLowerCase())) continue; // roots must match a name
    if (!isSafeToFreeze(e, selfPid, uid)) continue;
    walk(e.pid, new Set());
  }
  return result;
}

/** /proc/<pid>/stat field 22 (starttime in clock ticks). comm (field 2) can
 *  contain spaces and parens, so everything after the LAST ')' is split. */
export function parseStatStartTime(stat: string): number | null {
  const rest = statRest(stat);
  const raw = rest?.[19];
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** /proc/<pid>/stat field 4 (parent pid) — the process-tree walk's edge. */
export function parseStatPpid(stat: string): number | null {
  const raw = statRest(stat)?.[1];
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function statRest(stat: string): string[] | null {
  const close = stat.lastIndexOf(')');
  if (close === -1) return null;
  return stat.slice(close + 1).trim().split(/\s+/);
}

const LID_DIR = '/proc/acpi/button/lid';
const KBD_LED = '/sys/class/leds/:white:kbd_backlight/brightness';

/** process.getuid is typed optional in newer @types/node (absent on Windows). */
function currentUid(): number {
  return typeof process.getuid === 'function' ? process.getuid() : -1;
}

/** One /proc scan: pid, comm, uid and ppid for every readable process. */
function scanProcEntries(): ProcEntry[] {
  const entries: ProcEntry[] = [];
  let dirs: string[];
  try {
    dirs = fs.readdirSync('/proc').filter(d => /^\d+$/.test(d));
  } catch {
    return entries;
  }
  for (const dir of dirs) {
    const pid = Number(dir);
    if (pid <= 2) continue;
    try {
      const stat = fs.readFileSync(`/proc/${dir}/stat`, 'utf8');
      const open = stat.indexOf('(');
      const close = stat.lastIndexOf(')');
      if (open === -1 || close === -1 || close < open) continue;
      const name = stat.slice(open + 1, close).replace(/\0/g, '').trim().toLowerCase();
      const ppid = parseStatPpid(stat);
      if (ppid === null) continue;
      const { uid } = fs.statSync(`/proc/${dir}`);
      entries.push({ pid, name, uid, ppid });
    } catch {
      continue; // process vanished mid-scan
    }
  }
  return entries;
}

/** Scan /proc for the current user's freezable processes matching `names`,
 *  expanded to whole process trees. */
function scanFreezableProcs(names: string[], uid: number): number[] {
  return selectProcTree(scanProcEntries(), new Set(names.map(n => n.toLowerCase())), process.pid, uid);
}

function lidStatePath(): string | null {
  try {
    const dir = fs.readdirSync(LID_DIR).find(d => d.startsWith('LID'));
    return dir ? path.join(LID_DIR, dir, 'state') : null;
  } catch {
    return null;
  }
}

export function resolveNiriSocket(
  runtimeDir: string = process.env.XDG_RUNTIME_DIR || (typeof process.getuid === 'function' ? `/run/user/${process.getuid()}` : '/run/user/1000'),
  isPidAlive: (pid: number) => boolean = (pid: number) => {
    try {
      return fs.existsSync(`/proc/${pid}`);
    } catch {
      return false;
    }
  },
  readdirSync: (dir: string) => string[] = fs.readdirSync,
  statSync: (p: string) => { mtimeMs: number } = fs.statSync,
): string | null {
  try {
    const files = readdirSync(runtimeDir);
    const candidates: { path: string; mtimeMs: number }[] = [];
    for (const f of files) {
      if (!/^niri\..*\.sock$/.test(f)) continue;
      const fullPath = path.join(runtimeDir, f);
      // Format is typically niri.<display>.<pid>.sock (e.g. niri.wayland-1.3251.sock)
      const parts = f.slice(0, -5).split('.');
      const pidStr = parts[parts.length - 1];
      const pid = parseInt(pidStr, 10);
      if (Number.isFinite(pid) && pid > 0) {
        if (!isPidAlive(pid)) continue;
      }
      try {
        const stat = statSync(fullPath);
        candidates.push({ path: fullPath, mtimeMs: stat.mtimeMs });
      } catch {
        // unstatable or vanished
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return candidates.length > 0 ? candidates[0].path : null;
  } catch {
    return null;
  }
}

export class RealSystem implements System {
  now(): number {
    return Date.now();
  }

  lidClosed(): boolean {
    const file = lidStatePath();
    if (!file) return false; // no lid device → nothing to close
    return fs.readFileSync(file, 'utf8').includes('closed');
  }

  displayPower(
    on: boolean,
    deps?: {
      resolveSocket?: () => string | null;
      exec?: (cmd: string, args: string[], env?: NodeJS.ProcessEnv) => string;
    },
  ): void {
    const action = on ? 'power-on-monitors' : 'power-off-monitors';
    const resolve = deps?.resolveSocket ?? resolveNiriSocket;
    const run = deps?.exec ?? execQuick;

    let socket = resolve();
    const firstEnv: NodeJS.ProcessEnv = { ...process.env };
    if (socket) {
      firstEnv.NIRI_SOCKET = socket;
    }

    try {
      run('niri', ['msg', 'action', action], firstEnv);
    } catch (firstErr) {
      // Retry once with a freshly resolved socket
      socket = resolve();
      const retryEnv: NodeJS.ProcessEnv = { ...process.env };
      if (socket) {
        retryEnv.NIRI_SOCKET = socket;
      }
      run('niri', ['msg', 'action', action], retryEnv);
    }
  }

  kbdLight(): number | null {
    try {
      const n = parseInt(fs.readFileSync(KBD_LED, 'utf8').trim(), 10);
      return Number.isFinite(n) ? n : null;
    } catch {
      return null;
    }
  }

  setKbdLight(n: number): void {
    fs.writeFileSync(KBD_LED, String(n));
  }

  muted(): boolean | null {
    try {
      return /\[MUTED\]/.test(execQuick('wpctl', ['get-volume', '@DEFAULT_AUDIO_SINK@']));
    } catch {
      return null; // wpctl missing or hung past the timeout — don't guess
    }
  }

  setMuted(muted: boolean): void {
    execQuick('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', muted ? '1' : '0']);
  }

  findProcs(names: string[]): number[] {
    return scanFreezableProcs(names, currentUid());
  }

  procStartTime(pid: number): number | null {
    try {
      return parseStatStartTime(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
    } catch {
      return null;
    }
  }

  signal(pid: number, sig: 'SIGSTOP' | 'SIGCONT' | 'SIGTERM'): void {
    process.kill(pid, sig);
  }

  battery(): BatteryReading {
    let percent: number | null = null;
    let charging = false;
    let onAC = false;
    try {
      const supplies = fs.readdirSync('/sys/class/power_supply');
      const bat = supplies.find(d => /^BAT/i.test(d));
      if (bat) {
        const cap = parseInt(fs.readFileSync(`/sys/class/power_supply/${bat}/capacity`, 'utf8').trim(), 10);
        percent = Number.isFinite(cap) ? cap : null;
        const status = fs.readFileSync(`/sys/class/power_supply/${bat}/status`, 'utf8').trim();
        charging = /Charging|Full/.test(status);
      }
      const ac = supplies.find(d => /^(ADP|AC)/i.test(d));
      if (ac) {
        onAC = fs.readFileSync(`/sys/class/power_supply/${ac}/online`, 'utf8').trim() === '1';
      }
    } catch {
      return { percent: null, charging: false, onAC: false };
    }
    return { percent, charging, onAC };
  }

  // The coretemp hwmon whose tempN_label is "Package id 0" — per the ground
  // facts, that is this machine's CPU package sensor (milli-°C).
  packageTempC(): number | null {
    try {
      for (const hwmon of fs.readdirSync('/sys/class/hwmon')) {
        const base = `/sys/class/hwmon/${hwmon}`;
        let name = '';
        try {
          name = fs.readFileSync(`${base}/name`, 'utf8').trim();
        } catch {
          continue;
        }
        if (name !== 'coretemp') continue;
        for (const entry of fs.readdirSync(base)) {
          const m = /^(temp\d+)_label$/.exec(entry);
          if (!m) continue;
          let label = '';
          try {
            label = fs.readFileSync(`${base}/${entry}`, 'utf8').trim();
          } catch {
            continue;
          }
          if (label !== 'Package id 0') continue;
          const input = parseInt(fs.readFileSync(`${base}/${m[1]}_input`, 'utf8').trim(), 10);
          return Number.isFinite(input) ? input / 1000 : null;
        }
      }
    } catch {
      // fall through
    }
    return null;
  }

  // The helper is the only privileged code; if sudo or the helper is missing,
  // these throw and the daemon logs once and carries on without power saving.
  powerSave(): void {
    execQuick('sudo', ['-n', '/usr/local/sbin/insomnia-power', 'save']);
  }

  powerRestore(): void {
    execQuick('sudo', ['-n', '/usr/local/sbin/insomnia-power', 'restore']);
  }

  // A crashed daemon's systemd-inhibit child is reparented to init and keeps
  // holding the lid lock — find it by full cmdline (exact argument match, not
  // a substring scan), own uid only.
  findInhibitors(): number[] {
    const pids: number[] = [];
    let dirs: string[];
    try {
      dirs = fs.readdirSync('/proc').filter(d => /^\d+$/.test(d));
    } catch {
      return pids;
    }
    for (const dir of dirs) {
      const pid = Number(dir);
      if (pid === process.pid) continue;
      try {
        const { uid } = fs.statSync(`/proc/${dir}`);
        if (uid !== currentUid()) continue;
        const args = fs.readFileSync(`/proc/${dir}/cmdline`, 'utf8').split('\0').filter(Boolean);
        if (args.length === 0) continue;
        if (path.basename(args[0]) !== 'systemd-inhibit') continue;
        if (!args.includes('--who=insomnia')) continue;
        pids.push(pid);
      } catch {
        continue; // process vanished mid-scan
      }
    }
    return pids;
  }

  // The inhibitor is a child process: while it runs, the lock is held; killing
  // it releases the lock. detached:false (explicit) keeps it in the daemon's
  // own process group, and recover.ts kills any that outlive the daemon.
  inhibit(): Inhibitor {
    const child: ChildProcess = spawn(
      'systemd-inhibit',
      [
        '--what=handle-lid-switch:sleep:idle',
        '--who=insomnia',
        '--why=Insomnia session',
        '--mode=block',
        'sleep', 'infinity',
      ],
      // stderr is captured so a lock that refuses to be taken can say why.
      { stdio: ['ignore', 'ignore', 'pipe'], detached: false },
    );
    let released = false;
    let death: string | null = null;
    let stderrTail = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-200);
    });
    child.once('error', (err: Error) => {
      death = death ?? `systemd-inhibit failed to start: ${err.message}`;
    });
    child.once('exit', (code, signal) => {
      const how = code !== null ? `code ${code}` : `signal ${signal}`;
      death = death ?? `systemd-inhibit exited (${how})${stderrTail ? `: ${stderrTail.trim()}` : ''}`;
    });
    return {
      release(): void {
        if (released) return;
        released = true;
        child.kill('SIGTERM');
      },
      alive(): boolean {
        return !released && death === null && child.exitCode === null && child.signalCode === null;
      },
      why(): string | null {
        return death;
      },
    };
  }

  inhibitLid(why = 'lock, then suspend after 5 min'): Inhibitor {
    const child: ChildProcess = spawn(
      'systemd-inhibit',
      [
        '--what=handle-lid-switch',
        '--who=insomnia',
        `--why=${why}`,
        '--mode=block',
        'sleep', 'infinity',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], detached: false },
    );
    let released = false;
    let death: string | null = null;
    let stderrTail = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-200);
    });
    child.once('error', (err: Error) => {
      death = death ?? `systemd-inhibit failed to start: ${err.message}`;
    });
    child.once('exit', (code, signal) => {
      const how = code !== null ? `code ${code}` : `signal ${signal}`;
      death = death ?? `systemd-inhibit exited (${how})${stderrTail ? `: ${stderrTail.trim()}` : ''}`;
    });
    return {
      release(): void {
        if (released) return;
        released = true;
        child.kill('SIGTERM');
      },
      alive(): boolean {
        return !released && death === null && child.exitCode === null && child.signalCode === null;
      },
      why(): string | null {
        return death;
      },
    };
  }

  lock(): void {
    execQuick('dms', ['ipc', 'call', 'lock', 'lock']);
  }

  isLocked(): boolean | null {
    try {
      const out = execQuick('dms', ['ipc', 'call', 'lock', 'isLocked']).trim();
      if (out === 'true') return true;
      if (out === 'false') return false;
      return null;
    } catch {
      return null;
    }
  }

  suspend(): void {
    execQuick('systemctl', ['suspend']);
  }
}
