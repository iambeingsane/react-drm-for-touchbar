import dbus from 'dbus-next';
import { createLogger } from 'react-drm';
import { getOrStartSessionBusBridge } from './sessionBusBridge';

const log = createLogger('dbus');

export type BusFactory = (kind: 'session' | 'system', opts?: { busAddress?: string }) => dbus.MessageBus;

export interface OpenBusDeps {
  busFactory?: BusFactory;
  getUid?: () => number | undefined;
  getBridgeAddress?: () => string | null;
}

// dbus-next opens its socket lazily: sessionBus()/systemBus() return a handle
// synchronously and the SASL handshake happens later, on the socket's 'connect'
// event. When running as root, connecting directly to the desktop user's session bus
// fails because the daemon compares peer credentials (SO_PEERCRED, fixed at connect)
// with the socket owner, rejecting uid 0.
//
// In Phase 7, when running as root, openBus('session', ...) routes connections
// through a privilege-dropped forwarder (sessionBusBridge) running as the bus owner.
//
// Attaching the error handler here ensures any bus failure reports as a one-line warning
// instead of becoming an uncaught exception.
export function openBus(
  kind: 'session' | 'system',
  label: string,
  deps?: OpenBusDeps,
): dbus.MessageBus {
  const getUid = deps?.getUid ?? (() => process.getuid?.());
  const busFactory =
    deps?.busFactory ??
    ((k: 'session' | 'system', opts?: { busAddress?: string }) =>
      k === 'session'
        ? (opts ? dbus.sessionBus(opts) : dbus.sessionBus())
        : dbus.systemBus());
  const getBridgeAddress = deps?.getBridgeAddress ?? getOrStartSessionBusBridge;

  let bus: dbus.MessageBus;

  if (kind === 'session') {
    const isRoot = getUid() === 0;
    if (isRoot) {
      const bridgeAddress = getBridgeAddress();
      if (bridgeAddress) {
        bus = busFactory('session', { busAddress: bridgeAddress });
      } else {
        log.warn(`${label}: unable to bridge to user session bus, using direct session bus`);
        bus = busFactory('session');
      }
    } else {
      bus = busFactory('session');
    }
  } else {
    bus = busFactory('system');
  }

  bus.on('error', e => {
    const err = e as Error & { code?: string };
    log.warn(`${label}: ${kind} bus failed — ${err.code ?? ''} ${err.message}`.trim());
  });

  return bus;
}
