// The insomnia daemon: owns the session, the inhibitor child process, the
// journal and the control socket. Runs as the user (systemd --user unit).

import net from 'net';
import fs from 'fs';
import path from 'path';
import { RealSystem, type System, type Inhibitor } from './system';
import { Session, type EndedReason } from './session';
import { Journal } from './journal';
import { encodeLine, parseRequest, type Reply, type Request } from './protocol';
import { parseDuration } from './duration';
import { loadConfig, defaultConfigPath, DEFAULT_CONFIG, type InsomniaConfig } from './config';
import * as lidActions from './lidActions';
import { evaluate } from './rules';
import { recover } from './recover';

export interface DaemonOpts {
  socketPath?: string;
  sys?: System;
  journal?: Journal;
  /** Session tick interval; the real daemon ticks every second. */
  tickMs?: number;
  log?: (msg: string) => void;
  /** Lid-action config; defaults to loading ~/.config/insomnia/config.json.
   *  Tests inject one so they never touch the real config file. */
  config?: Partial<InsomniaConfig>;
}

export interface Daemon {
  socketPath: string;
  /** Stops any active session (releases the inhibitor, clears the journal
   *  entry), closes the socket and removes its file. */
  close(): Promise<void>;
}

function clockAt(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function defaultSocketPath(): string {
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (!runtimeDir) throw new Error('XDG_RUNTIME_DIR is not set; cannot place the insomnia socket');
  return path.join(runtimeDir, 'insomnia.sock');
}

export async function startDaemon(opts: DaemonOpts = {}): Promise<Daemon> {
  const socketPath = opts.socketPath ?? defaultSocketPath();
  const sys = opts.sys ?? new RealSystem();
  const journal = opts.journal ?? new Journal(Journal.defaultPath());
  const tickMs = opts.tickMs ?? 1000;
  const log = opts.log ?? ((msg: string) => console.log(`insomnia: ${msg}`));
  const rawConfig = opts.config ?? loadConfig(defaultConfigPath(), log);
  const config: InsomniaConfig = {
    lidClosed: { ...DEFAULT_CONFIG.lidClosed, ...rawConfig.lidClosed },
    safety: { ...DEFAULT_CONFIG.safety, ...rawConfig.safety },
    lid: { ...DEFAULT_CONFIG.lid, ...rawConfig.lid },
  };

  const session = new Session(sys);
  let lastEnded: { reason: EndedReason; at: number } | null = null;
  let lastLidClosed: boolean | null = null;
  let suspendTimerEndsAt: number | null = null;

  // Startup recovery (Phase 4), BEFORE the socket opens and BEFORE acquiring
  // the permanent lid inhibitor: clean up any leftover journal entries and
  // orphaned inhibitor children from a previous crashed/killed daemon.
  const recovered = recover(sys, journal, log);
  if (recovered.crashed) {
    lastEnded = { reason: 'crashed', at: recovered.crashed.startedAt };
    log('previous session was interrupted by a daemon crash — not resumed');
  }

  // Permanent handle-lid-switch inhibitor (Phase 7 & 7b): taken AFTER recover()
  // so startup recovery does not immediately kill our newly spawned child.
  let lidInhibitor: Inhibitor | null = null;
  let lidInhibitorDeadStreak = 0;
  let nextLidInhibitorRetryAt = 0;

  const takeLidInhibitor = (): void => {
    try {
      lidInhibitor = sys.inhibitLid();
      lidInhibitorDeadStreak = 0;
    } catch (e: any) {
      log(`cannot acquire permanent lid inhibitor: ${e && e.message ? e.message : e}`);
    }
  };
  takeLidInhibitor();

  const checkLidInhibitor = (): void => {
    if (lidInhibitor && lidInhibitor.alive()) {
      if (lidInhibitorDeadStreak > 0) {
        lidInhibitorDeadStreak = 0;
        log('permanent lid inhibitor re-acquired');
      }
      return;
    }

    const now = sys.now();
    if (lidInhibitorDeadStreak === 0) {
      const why = lidInhibitor ? lidInhibitor.why() : null;
      log(`permanent lid inhibitor lost${why ? `: ${why}` : ''} — re-acquiring`);
    }
    lidInhibitorDeadStreak++;

    if (now >= nextLidInhibitorRetryAt) {
      try {
        lidInhibitor = sys.inhibitLid();
        if (lidInhibitor && lidInhibitor.alive()) {
          lidInhibitorDeadStreak = 0;
          log('permanent lid inhibitor re-acquired');
          return;
        }
      } catch (e: any) {
        log(`permanent lid inhibitor re-acquire failed: ${e && e.message ? e.message : e}`);
      }
      const backoffMs = Math.min(1000 * Math.pow(2, Math.min(lidInhibitorDeadStreak - 1, 4)), 16000);
      nextLidInhibitorRetryAt = now + backoffMs;
    }
  };

  const suspendSystem = (): void => {
    try {
      sys.suspend();
    } catch (e: any) {
      log(`cannot suspend system: ${e && e.message ? e.message : e} — releasing permanent inhibitor so logind can suspend`);
      if (lidInhibitor) {
        lidInhibitor.release();
        lidInhibitor = null;
      }
      nextLidInhibitorRetryAt = sys.now() + 30000;
    }
  };

  session.on('started', ({ endsAt }) => {
    lastEnded = null;
    suspendTimerEndsAt = null;
    // Journal first, inhibitor second (started emits after the inhibitor is
    // taken). Replacing an active start rewrites the single session entry.
    journal.remove(e => e.kind === 'session');
    journal.append({ kind: 'session', startedAt: sys.now() });
    log(endsAt === null ? 'session started (until stopped)' : `session started until ${clockAt(endsAt)}`);
  });
  session.on('extended', ({ endsAt }) => {
    log(endsAt === null ? 'session extended (until stopped)' : `session extended until ${clockAt(endsAt)}`);
  });
  session.on('ended', ({ reason }) => {
    lastEnded = { reason, at: sys.now() };
    journal.remove(e => e.kind === 'session');
    log(`session ended (${reason})`);

    let closed = false;
    try {
      closed = sys.lidClosed();
    } catch {}

    if (closed) {
      if (reason === 'battery-low' || reason === 'too-hot') {
        suspendTimerEndsAt = null;
        log(`session ended (${reason}) with lid closed — suspending immediately`);
        suspendSystem();
      } else {
        if (config.lid.suspendAfterMin === 0) {
          suspendTimerEndsAt = null;
          log('suspending now (countdown done)');
          suspendSystem();
        } else {
          suspendTimerEndsAt = sys.now() + config.lid.suspendAfterMin * 60 * 1000;
          log(`suspend in ${config.lid.suspendAfterMin} min (no session)`);
        }
      }
    }
  });
  session.on('reacquired', () => {
    // Emitted only once the new lock has been seen alive for a tick — this is
    // a fact, not a hope.
    log('sleep lock re-acquired');
  });
  session.on('locklost', ({ streak, why }) => {
    if (streak <= 1) log('sleep lock lost — retrying');
    else log(`could not take the sleep lock${why ? `: ${why}` : ''}`);
  });

  const replyFor = (): Reply => {
    const snap = session.snapshot();
    let lidStatus: 'closed' | 'open' = 'open';
    try {
      lidStatus = sys.lidClosed() ? 'closed' : 'open';
    } catch {}

    let lockedStatus: boolean | null = null;
    try {
      lockedStatus = sys.isLocked();
    } catch {}

    let suspendInSec: number | null = null;
    if (suspendTimerEndsAt !== null) {
      const remainingMs = Math.max(0, suspendTimerEndsAt - sys.now());
      suspendInSec = Math.ceil(remainingMs / 1000);
    }

    const reply: Reply = {
      ok: true,
      state: snap.state,
      endsAt: snap.endsAt,
      remainingSec: snap.remainingSec,
      battery: null,
      tempC: null,
      powerSave: powerSaveActive,
      lid: lidStatus,
      locked: lockedStatus,
      lidInhibitor: Boolean(lidInhibitor && lidInhibitor.alive()),
    };
    if (suspendInSec !== null) {
      reply.suspendIn = suspendInSec;
    }
    if (snap.state === 'idle' && lastEnded) reply.lastEnded = { ...lastEnded };
    try {
      reply.battery = sys.battery();
    } catch {
      reply.battery = null;
    }
    try {
      reply.tempC = sys.packageTempC();
    } catch {
      reply.tempC = null;
    }
    return reply;
  };

  const handle = (line: string): Reply => {
    let req: Request;
    try {
      req = parseRequest(line);
    } catch (e: any) {
      return { ok: false, error: e.message ?? String(e) };
    }
    try {
      switch (req.cmd) {
        case 'start': {
          const durMs = parseDuration(req.dur); // throws → ok:false below
          session.start(durMs);
          return replyFor();
        }
        case 'add': {
          const durMs = parseDuration(req.dur);
          if (durMs === null) throw new Error('cannot add forever to a running session');
          session.add(durMs);
          return replyFor();
        }
        case 'stop':
          session.stop();
          return replyFor();
        case 'status':
          return replyFor();
      }
    } catch (e: any) {
      return { ok: false, error: e.message ?? String(e) };
    }
  };

  // A leftover socket file from a SIGKILLed daemon would block listen();
  // removing it is safe because bind() below would otherwise fail anyway.
  if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);

  const server = net.createServer(conn => {
    let buf = '';
    conn.on('data', chunk => {
      buf += chunk.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        conn.write(encodeLine(handle(line)));
      }
    });
    conn.on('error', () => {
      // Client went away mid-request; nothing to clean up.
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  fs.chmodSync(socketPath, 0o600); // user-only: root (the bar) may also connect, nobody else

  // Lid poll, riding the tick: runs always (Phase 7).
  // Transitions manage screen locking, session lid actions, and delayed suspend.
  let lidApplied = false;
  const checkLid = (): void => {
    let closed: boolean;
    try {
      closed = sys.lidClosed();
    } catch (e: any) {
      log(`cannot read lid state: ${e && e.message ? e.message : e}`);
      return;
    }

    const sessionActive = session.snapshot().state === 'active';

    if (closed && (lastLidClosed === false || lastLidClosed === null)) {
      lastLidClosed = true;

      // Lock first before any other lid action
      if (config.lid.lockOnClose !== false) {
        try {
          sys.lock();
          log('lid closed — screen locked');
        } catch (e: any) {
          log(`lock failed: ${e && e.message ? e.message : e}`);
        }
      }

      if (sessionActive) {
        log('lid closed — session active, no suspend');
        if (!lidApplied) {
          lidApplied = true;
          lidActions.apply(config.lidClosed, sys, journal, log);
          log('lid closed — power-saving actions applied (display/keyboard/mute/freeze per config)');
        }
        suspendTimerEndsAt = null;
      } else {
        if (config.lid.suspendAfterMin === 0) {
          suspendTimerEndsAt = null;
          log('suspending now (countdown done)');
          suspendSystem();
        } else {
          suspendTimerEndsAt = sys.now() + config.lid.suspendAfterMin * 60 * 1000;
          log(`suspend in ${config.lid.suspendAfterMin} min (no session)`);
        }
      }
    } else if (!closed && lastLidClosed === true) {
      lastLidClosed = false;
      if (suspendTimerEndsAt !== null) {
        log('suspend countdown cancelled (lid open)');
      }
      suspendTimerEndsAt = null;

      if (lidApplied) {
        lidApplied = false;
        lidActions.restore(sys, journal, log);
        log('lid open — previous display, keyboard, audio and app state restored');
      }
    } else if (closed) {
      if (!sessionActive && suspendTimerEndsAt !== null) {
        if (sys.now() >= suspendTimerEndsAt) {
          suspendTimerEndsAt = null;
          log('suspending now (countdown done)');
          suspendSystem();
        }
      }
    } else {
      lastLidClosed = false;
    }
  };

  // Safety rules (battery/heat), checked every 30 s of a session.
  let powerSaveActive = false;
  let powerSaveFailureLogged = false;
  const logPowerSaveFailureOnce = (msg: string): void => {
    if (powerSaveFailureLogged) return;
    powerSaveFailureLogged = true;
    log(msg);
  };
  const powerCheck = (): void => {
    let reading;
    try {
      const b = sys.battery();
      reading = { batteryPercent: b.percent, onAC: b.onAC, tempC: sys.packageTempC() };
    } catch {
      return; // nothing readable — the rules say nothing
    }
    const outcome = evaluate(reading, config.safety, { powerSaveActive });
    if (outcome.end) {
      session.stop(outcome.end); // 'ending' → restore (incl. CPU mode) before release
      return;
    }
    if (outcome.powerSaveChange === 'enter') {
      try {
        journal.append({ kind: 'powersave' }); // journal first, change second
        sys.powerSave();
        powerSaveActive = true;
        powerSaveFailureLogged = false;
        log(`power-saving CPU mode on (battery ${reading.batteryPercent ?? '?'}%, ${reading.tempC ?? '?'}°C)`);
      } catch (e: any) {
        journal.remove(x => x.kind === 'powersave'); // nothing changed — no undo needed
        logPowerSaveFailureOnce(
          `cannot enter power-saving mode (is /usr/local/sbin/insomnia-power installed and sudoers set up?); continuing without it: ${e && e.message ? e.message : e}`,
        );
      }
    } else if (outcome.powerSaveChange === 'exit' && powerSaveActive) {
      try {
        sys.powerRestore();
        journal.remove(x => x.kind === 'powersave');
        powerSaveActive = false;
        powerSaveFailureLogged = false;
        log('power-saving CPU mode off — previous governor/EPP restored');
      } catch (e: any) {
        logPowerSaveFailureOnce(`cannot restore the CPU power mode, will retry: ${e && e.message ? e.message : e}`);
      }
    }
  };

  // Restore before the inhibitor is released, for every way a session ends —
  // lid actions AND the CPU power mode (both live in the journal).
  session.on('ending', () => {
    const hadActions = lidApplied || powerSaveActive;
    lidApplied = false;
    powerSaveActive = false;
    if (!hadActions) return;
    lidActions.restore(sys, journal, log);
    log('session ending — previous state restored');
  });

  // A throw out of a setInterval callback would crash the daemon (e.g. the
  // lock re-acquisition failing at spawn time); log it and keep serving.
  let tickCount = 0;
  const timer = setInterval(() => {
    tickCount += 1;
    try {
      session.tick(sys.now());
    } catch (e: any) {
      log(`tick failed: ${e && e.message ? e.message : e}`);
    }
    try {
      checkLid();
    } catch (e: any) {
      log(`lid check failed: ${e && e.message ? e.message : e}`);
    }
    try {
      checkLidInhibitor();
    } catch (e: any) {
      log(`lid inhibitor check failed: ${e && e.message ? e.message : e}`);
    }
    if (session.snapshot().state === 'active' && tickCount % 30 === 0) {
      try {
        powerCheck();
      } catch (e: any) {
        log(`power check failed: ${e && e.message ? e.message : e}`);
      }
    }
  }, tickMs);

  log(`listening on ${socketPath}`);
  return {
    socketPath,
    close: () =>
      new Promise<void>(resolve => {
        clearInterval(timer);
        session.stop();
        if (lidInhibitor) {
          lidInhibitor.release();
          lidInhibitor = null;
        }
        server.close(() => {
          try {
            fs.unlinkSync(socketPath);
          } catch (e: any) {
            if (!e || e.code !== 'ENOENT') throw e;
          }
          resolve();
        });
      }),
  };
}

if (require.main === module) {
  startDaemon().then(
    daemon => {
      const bye = () => {
        daemon.close().then(
          () => process.exit(0),
          () => process.exit(1),
        );
      };
      process.on('SIGTERM', bye);
      process.on('SIGINT', bye);
    },
    err => {
      console.error(`insomnia: ${err && err.message ? err.message : err}`);
      process.exit(1);
    },
  );
}
