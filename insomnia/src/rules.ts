// Pure safety rules: given the current readings, the configured thresholds and
// the current power-save state, decide what (if anything) to do. No I/O — the
// daemon calls this every 30 s during a session.

export interface SafetyConfig {
  /** Enter power save below this battery percentage (on battery only). */
  lowPowerBelow: number;
  /** End the session below this battery percentage (on battery only). */
  endBelow: number;
  /** Enter power save at this package temperature (°C) and above. */
  hotC: number;
  /** End the session at this package temperature (°C) and above. */
  criticalC: number;
}

export interface PowerReading {
  /** Battery percentage, null when there is no readable battery. */
  batteryPercent: number | null;
  onAC: boolean;
  /** Package temperature in °C, null when unreadable. */
  tempC: number | null;
}

export interface PowerSaveState {
  powerSaveActive: boolean;
}

export type EndReason = 'battery-low' | 'too-hot';
export type PowerSaveChange = 'enter' | 'exit' | null;

export interface RuleOutcome {
  end: EndReason | null;
  powerSaveChange: PowerSaveChange;
}

// Hysteresis margins: leave power save only once the readings have clearly
// recovered, so a reading hovering at the threshold cannot flap the CPU mode
// (and the sudo helper) every 30 seconds.
const BATTERY_HYSTERESIS = 5;
const TEMP_HYSTERESIS = 5;

export function evaluate(reading: PowerReading, cfg: SafetyConfig, state: PowerSaveState): RuleOutcome {
  // Battery rules only exist on battery power; null percent = unreadable.
  const onBatteryPercent = !reading.onAC && reading.batteryPercent !== null ? reading.batteryPercent : null;
  const temp = reading.tempC;

  let end: EndReason | null = null;
  if (onBatteryPercent !== null && onBatteryPercent < cfg.endBelow) end = 'battery-low';
  if (end === null && temp !== null && temp >= cfg.criticalC) end = 'too-hot';

  if (end !== null) return { end, powerSaveChange: null }; // the ending restore undoes power save

  // Power save is wanted while the battery is low or the package is hot.
  const enterWanted =
    (onBatteryPercent !== null && onBatteryPercent < cfg.lowPowerBelow) ||
    (temp !== null && temp >= cfg.hotC);
  // Leave only when BOTH sides have recovered: battery ≥ threshold + 5 % (or
  // on AC / unreadable — battery rules don't apply) and temp ≤ hotC − 5 (or
  // unreadable — heat rules don't apply).
  const batteryRecovered = onBatteryPercent === null || onBatteryPercent >= cfg.lowPowerBelow + BATTERY_HYSTERESIS;
  const tempRecovered = temp === null || temp <= cfg.hotC - TEMP_HYSTERESIS;

  if (state.powerSaveActive) {
    return { end: null, powerSaveChange: batteryRecovered && tempRecovered ? 'exit' : null };
  }
  return { end: null, powerSaveChange: enterWanted ? 'enter' : null };
}
