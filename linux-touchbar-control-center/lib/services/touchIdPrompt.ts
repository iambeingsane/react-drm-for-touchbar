import { Message, MessageFlag, MessageType } from 'dbus-next';

export type TouchIdPromptState = 'idle' | 'waiting';
type Call = (message: Message) => Promise<Message | null>;
type PromptBus = {
  call: Call;
  disconnect(): void;
  on(event: 'error', listener: () => void): unknown;
  on(event: 'message', listener: (message: Message) => void): unknown;
};

const DBUS = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';
const PROPS = 'org.freedesktop.DBus.Properties';
const FPRINT = 'net.reactivated.Fprint';
const DEVICE = 'net.reactivated.Fprint.Device';
const DEVICE_PATH = '/net/reactivated/Fprint/Device/0';

const LEGACY = 'org.kait2en.TouchId';
const LEGACY_PATH = '/org/kait2en/TouchId';
const LEGACY_MATCH = `type='signal',sender='${LEGACY}',path='${LEGACY_PATH}',interface='${LEGACY}',member='Changed'`;

function daemonCall(member: string, argument: string): Message {
  return new Message({
    destination: DBUS, path: DBUS_PATH, interface: DBUS, member,
    signature: 's', body: [argument], flags: MessageFlag.NO_AUTO_START,
  });
}

async function ownerOf(call: Call, name: string): Promise<string | null> {
  let reply: Message | null;
  try {
    reply = await call(daemonCall('GetNameOwner', name));
  } catch (error) {
    if ((error as { type?: string } | null)?.type === 'org.freedesktop.DBus.Error.NameHasNoOwner') {
      return null;
    }
    throw error;
  }
  const owner: unknown = reply?.body[0];
  if (reply?.sender !== DBUS || reply.signature !== 's' || reply.body.length !== 1 ||
      typeof owner !== 'string' || !/^:[\w-]+(?:\.[\w-]+)+$/.test(owner)) {
    throw new Error('invalid D-Bus owner reply');
  }
  return owner;
}

/** Observe precisely one public Boolean. Do not claim, start, or activate an authenticator. */
export async function readFprintPrompt(call: Call): Promise<{ owner: string | null; state: TouchIdPromptState }> {
  const owner = await ownerOf(call, FPRINT);
  if (owner === null) return { owner, state: 'idle' };

  const reply = await call(new Message({
    destination: FPRINT, path: DEVICE_PATH, interface: PROPS, member: 'Get',
    signature: 'ss', body: [DEVICE, 'finger-needed'], flags: MessageFlag.NO_AUTO_START,
  }));
  const value = reply?.body[0] as { signature?: unknown; value?: unknown } | undefined;
  if (reply?.sender !== owner || reply.signature !== 'v' || reply.body.length !== 1 ||
      value?.signature !== 'b' || typeof value.value !== 'boolean' ||
      await ownerOf(call, FPRINT) !== owner) {
    throw new Error('fingerprint prompt or owner changed during read');
  }
  return { owner, state: value.value ? 'waiting' : 'idle' };
}

function withDeadline<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('fingerprint prompt timed out')), ms);
    timer.unref?.();
  });
  return Promise.race([task, deadline]).finally(() => clearTimeout(timer));
}

type Timing = { activeMs?: number; waitingMs?: number; idleMs?: number; timeoutMs?: number; onSourceReset?: () => void };

/**
 * One read at a time, with a fresh connection after a timeout. Passive features
 * only: no pending calls accumulate, no generic D-Bus monitor is installed,
 * and no result, scan status or identity enters the renderer.
 */
export function watchTouchIdPrompt(
  open: () => PromptBus,
  onState: (state: TouchIdPromptState) => void,
  { activeMs = 300, waitingMs = 160, idleMs = 1500, timeoutMs = 400, onSourceReset }: Timing = {},
): () => void {
  // A preview must not observe the desktop's real fingerprint prompt.
  if (process.env.REACT_DRM_BACKEND === 'preview') return () => {};
  let stopped = false;
  let bus: PromptBus | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: TouchIdPromptState = 'idle';
  let fprintOwner: string | null | undefined;
  let legacyOwner: string | null = null;
  let legacyWaitingUntil = 0;
  let matchedLegacy = false;

  function publish(next: TouchIdPromptState) {
    if (stopped || next === state) return;
    state = next;
    onState(next);
  }

  function close(connection: PromptBus) {
    if (bus !== connection) return;
    bus = null;
    legacyOwner = null;
    legacyWaitingUntil = 0;
    matchedLegacy = false;
    fprintOwner = undefined;
    try { connection.disconnect(); } catch { /* socket already closed */ }
    if (!stopped) onSourceReset?.();
  }

  function getBus() {
    if (bus) return bus;
    const connection = open();
    bus = connection;
    connection.on('error', () => {
      if (bus !== connection) return;
      close(connection);
      publish('idle');
    });
    connection.on('message', (message: Message) => {
      // The only match installed by this watcher is the exact legacy signal.
      if (bus !== connection || fprintOwner !== null || !legacyOwner ||
          message.type !== MessageType.SIGNAL || message.sender !== legacyOwner ||
          message.path !== LEGACY_PATH || message.interface !== LEGACY ||
          message.member !== 'Changed' || message.signature !== 's' || message.body.length !== 1) return;
      const waiting = message.body[0] === 'waiting';
      legacyWaitingUntil = waiting ? Date.now() + 20_000 : 0;
      publish(waiting ? 'waiting' : 'idle');
    });
    return connection;
  }

  async function sample(call: Call) {
    const primary = await readFprintPrompt(call);
    if (primary.owner !== null) return { primary, fallback: null, installedMatch: matchedLegacy };

    // Retain compatibility only when the standard service is genuinely absent,
    // not after an authorization error, malformed reply, or timeout.
    const fallback = await ownerOf(call, LEGACY);
    if (fallback !== null && !matchedLegacy) await call(daemonCall('AddMatch', LEGACY_MATCH));
    return { primary, fallback, installedMatch: matchedLegacy || fallback !== null };
  }

  async function poll() {
    let connection: PromptBus | undefined;
    try {
      connection = getBus();
      const current = connection;
      const reader: Call = async message => {
        if (stopped || bus !== current) throw new Error('fingerprint connection closed');
        return current.call(message);
      };
      const next = await withDeadline(sample(reader), timeoutMs);
      if (stopped || bus !== connection) return;
      matchedLegacy = next.installedMatch;
      const ownerChanged = fprintOwner !== undefined && fprintOwner !== next.primary.owner;
      fprintOwner = next.primary.owner;
      if (next.fallback !== legacyOwner || fprintOwner !== null) legacyWaitingUntil = 0;
      legacyOwner = next.fallback;
      if (ownerChanged) onSourceReset?.();
      publish(ownerChanged ? 'idle' : fprintOwner !== null
        ? next.primary.state
        : legacyWaitingUntil > Date.now() ? 'waiting' : 'idle');
    } catch {
      if (connection) close(connection);
      publish('idle');
    } finally {
      if (!stopped) {
        const interval = fprintOwner || legacyOwner
          ? state === 'waiting' ? Math.min(activeMs, waitingMs) : activeMs
          : idleMs;
        timer = setTimeout(() => { void poll(); }, interval);
        timer.unref?.();
      }
    }
  }

  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (bus) close(bus);
  };
}
