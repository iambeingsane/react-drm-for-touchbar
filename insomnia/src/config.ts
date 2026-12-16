// ~/.config/insomnia/config.json — created with defaults if missing; invalid
// or partially invalid files fall back to defaults per field (never crash the
// daemon, never clobber the user's file).

import fs from 'fs';
import os from 'os';
import path from 'path';
import type { SafetyConfig } from './rules';

export interface LidActionsConfig {
  displayOff: boolean;
  keyboardLightOff: boolean;
  mute: boolean;
  freezeApps: string[];
}

export interface LidConfig {
  lockOnClose: boolean;
  suspendAfterMin: number;
}

export interface InsomniaConfig {
  lidClosed: LidActionsConfig;
  safety: SafetyConfig;
  lid: LidConfig;
}

export const DEFAULT_CONFIG: InsomniaConfig = {
  lidClosed: {
    displayOff: true,
    keyboardLightOff: true,
    mute: true,
    freezeApps: ['slack', 'discord', 'whatsapp'],
  },
  safety: {
    lowPowerBelow: 40,
    endBelow: 10,
    hotC: 90,
    criticalC: 97,
  },
  lid: {
    lockOnClose: true,
    suspendAfterMin: 5,
  },
};

export function defaultConfigPath(): string {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(configHome, 'insomnia', 'config.json');
}

function copyDefaults(): InsomniaConfig {
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function sanitize(raw: unknown): InsomniaConfig {
  const cfg = copyDefaults();
  const root = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const lc = typeof root.lidClosed === 'object' && root.lidClosed !== null
    ? (root.lidClosed as Record<string, unknown>)
    : {};
  cfg.lidClosed.displayOff = boolOr(lc.displayOff, cfg.lidClosed.displayOff);
  cfg.lidClosed.keyboardLightOff = boolOr(lc.keyboardLightOff, cfg.lidClosed.keyboardLightOff);
  cfg.lidClosed.mute = boolOr(lc.mute, cfg.lidClosed.mute);
  if (Array.isArray(lc.freezeApps)) {
    cfg.lidClosed.freezeApps = lc.freezeApps
      .filter((n): n is string => typeof n === 'string' && n.trim() !== '')
      .map(n => n.trim().toLowerCase());
  }
  const safety = typeof root.safety === 'object' && root.safety !== null
    ? (root.safety as Record<string, unknown>)
    : {};
  cfg.safety.lowPowerBelow = numberOr(safety.lowPowerBelow, cfg.safety.lowPowerBelow);
  cfg.safety.endBelow = numberOr(safety.endBelow, cfg.safety.endBelow);
  cfg.safety.hotC = numberOr(safety.hotC, cfg.safety.hotC);
  cfg.safety.criticalC = numberOr(safety.criticalC, cfg.safety.criticalC);
  const lid = typeof root.lid === 'object' && root.lid !== null
    ? (root.lid as Record<string, unknown>)
    : {};
  cfg.lid.lockOnClose = boolOr(lid.lockOnClose, cfg.lid.lockOnClose);
  cfg.lid.suspendAfterMin = numberOr(lid.suspendAfterMin, cfg.lid.suspendAfterMin);
  if (cfg.lid.suspendAfterMin < 0) cfg.lid.suspendAfterMin = DEFAULT_CONFIG.lid.suspendAfterMin;
  return cfg;
}

export function loadConfig(file: string, log: (msg: string) => void = () => {}): InsomniaConfig {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e: any) {
    if (e && e.code === 'ENOENT') {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        fs.writeFileSync(tmp, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`);
        fs.renameSync(tmp, file);
        log(`created default config at ${file}`);
      } catch (we: any) {
        log(`cannot write default config (${we && we.message ? we.message : we}); using defaults`);
      }
      return copyDefaults();
    }
    log(`cannot read config (${e && e.message ? e.message : e}); using defaults`);
    return copyDefaults();
  }
  try {
    return sanitize(JSON.parse(raw));
  } catch {
    log(`config at ${file} is not valid JSON — using defaults (file left untouched)`);
    return copyDefaults();
  }
}
