import { selectProcTree, type System, type Inhibitor, type BatteryReading } from '../src/system';

// Test double for system.ts: never touches systemd-inhibit, /proc, audio or
// brightness. Records every inhibitor acquisition and every Phase 2 action so
// tests can count, order and release-check them.
export class FakeInhibitor implements Inhibitor {
  released = false;
  /** Simulates the child dying on its own — distinct from our own release(). */
  dead = false;
  whyReason: string | null = null;
  pid?: number;

  constructor(bornDead = false, private onRelease: (() => void) | null = null) {
    if (bornDead) {
      this.dead = true;
      this.whyReason = BORN_DEAD_WHY;
    }
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.onRelease?.();
  }

  alive(): boolean {
    return !this.released && !this.dead;
  }

  /** Simulates the child dying behind our back, with the reason the real
   *  inhibitor would report (its stderr tail). */
  die(why = 'fake: the inhibitor child died'): void {
    this.dead = true;
    this.whyReason = why;
  }

  why(): string | null {
    return this.dead ? this.whyReason : null;
  }
}

const BORN_DEAD_WHY = 'fake: the sleep lock is unavailable';

export interface FakeProc {
  pid: number;
  name: string; // comm, lowercased
  uid: number;
  startTime: number;
  /** Parent pid; default 1 (init) = a root only reachable by name match. */
  ppid?: number;
}

export class FakeSystem implements System {
  nowMs = 1_000_000;
  inhibitors: FakeInhibitor[] = [];
  /** When true, every new inhibitor is born dead — the lock can never be
   *  taken (Claude's Phase 1c repro). */
  deadLocks = false;

  // Phase 2 surface
  /** Lid state for lidClosed() — named `lid` so it cannot collide with the
   *  method of the System interface. */
  lid = false;
  displayOn = true;
  kbdBrightness: number | null = 2;
  mutedState: boolean | null = false;
  procs: FakeProc[] = [];
  signals: string[] = [];
  /** Ordered record of every Phase 2 action, for journal-before-change and
   *  restore-before-release order assertions. */
  calls: string[] = [];
  readonly uid = 1000;

  now(): number {
    return this.nowMs;
  }

  trackInhibitorPids = false;
  nextInhibitorPid = 7000;

  inhibit(): Inhibitor {
    const inh = new FakeInhibitor(this.deadLocks, () => this.calls.push('inhibitor-released'));
    const pid = this.nextInhibitorPid++;
    inh.pid = pid;
    if (this.trackInhibitorPids) {
      this.inhibitorPids.push(pid);
    }
    this.inhibitors.push(inh);
    return inh;
  }

  advance(ms: number): void {
    this.nowMs += ms;
  }

  // --- Phase 2 ---

  lidClosed(): boolean {
    return this.lid;
  }

  displayPower(on: boolean): void {
    this.calls.push(`displayPower(${on})`);
    this.displayOn = on;
  }

  kbdLight(): number | null {
    return this.kbdBrightness;
  }

  setKbdLight(n: number): void {
    this.calls.push(`setKbdLight(${n})`);
    this.kbdBrightness = n;
  }

  muted(): boolean | null {
    return this.mutedState;
  }

  setMuted(muted: boolean): void {
    this.calls.push(`setMuted(${muted})`);
    this.mutedState = muted;
  }

  findProcs(names: string[]): number[] {
    const wanted = new Set(names.map(n => n.toLowerCase()));
    this.calls.push(`findProcs(${[...wanted].join(',')})`);
    // Same pure tree walk as the real scan, over the fake process list.
    return selectProcTree(this.procs, wanted, process.pid, this.uid);
  }

  procStartTime(pid: number): number | null {
    return this.procs.find(p => p.pid === pid)?.startTime ?? null;
  }

  signal(pid: number, sig: 'SIGSTOP' | 'SIGCONT' | 'SIGTERM'): void {
    this.signals.push(`${sig}:${pid}`);
    this.calls.push(`signal(${sig}:${pid})`);
    if (sig === 'SIGTERM') {
      // a terminated inhibitor is gone — it cannot be found again
      this.inhibitorPids = this.inhibitorPids.filter(p => p !== pid);
      for (const inh of [...this.inhibitors, ...this.permanentInhibitors]) {
        if (inh.pid === pid) {
          inh.die(`fake: terminated by ${sig}`);
        }
      }
    }
  }

  /** Test helper: a frozen process died and its pid was reused. */
  reusePid(pid: number, newStartTime: number): void {
    const p = this.procs.find(x => x.pid === pid);
    if (p) p.startTime = newStartTime;
  }

  // --- Phase 3 ---
  /** Defaults are healthy: on AC, 100 %, cool — no safety rule fires unless a
   *  test changes them. */
  batteryReading: BatteryReading = { percent: 100, charging: false, onAC: true };
  tempC: number | null = 45;
  powerSaveOn = false;

  battery(): BatteryReading {
    return this.batteryReading;
  }

  packageTempC(): number | null {
    return this.tempC;
  }

  powerSave(): void {
    this.calls.push('powerSave()');
    this.powerSaveOn = true;
  }

  powerRestore(): void {
    this.calls.push('powerRestore()');
    this.powerSaveOn = false;
  }

  // --- Phase 4 ---
  /** PIDs that findInhibitors() reports as leftover insomnia inhibitors. */
  inhibitorPids: number[] = [];

  findInhibitors(): number[] {
    return this.inhibitorPids;
  }

  // --- Phase 7: lid lock & delayed suspend ---
  locked = false;
  lockCalls = 0;
  lockThrows = false;
  suspendCalls = 0;
  suspendThrows = false;
  permanentInhibitors: FakeInhibitor[] = [];

  inhibitLid(why = 'lock, then suspend after 5 min'): Inhibitor {
    const inh = new FakeInhibitor(this.deadLocks, () => this.calls.push('lid-inhibitor-released'));
    const pid = this.nextInhibitorPid++;
    inh.pid = pid;
    if (this.trackInhibitorPids) {
      this.inhibitorPids.push(pid);
    }
    this.permanentInhibitors.push(inh);
    this.calls.push(`inhibitLid(${why})`);
    return inh;
  }

  lock(): void {
    this.calls.push('lock()');
    this.lockCalls++;
    if (this.lockThrows) {
      throw new Error('fake: dms lock failed');
    }
    this.locked = true;
  }

  isLocked(): boolean | null {
    return this.locked;
  }

  suspend(): void {
    this.calls.push('suspend()');
    this.suspendCalls++;
    if (this.suspendThrows) {
      throw new Error('fake: systemctl suspend failed');
    }
  }
}
