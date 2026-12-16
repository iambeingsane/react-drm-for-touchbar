import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { useState, useEffect } from 'react';
import { createLogger } from 'react-drm';
import { DOCK } from '../utils/configLoader';
import { findUserRuntimeDir } from '../utils/sessionRuntime';
import { clamp } from '../hooks/useHScroll';

const log = createLogger('dock-store');

export interface UserDockApp {
  id: string;
  name?: string;
  command?: string;
  args?: string[];
  iconName?: string;
}

export type DockStyle = 'classic' | 'glass';

export interface UserDockConfig {
  version: number;
  apps: UserDockApp[];
  showAll: boolean;
  gap: number;
  iconSize: number;
  style: DockStyle;
  magnify: number;
  labels: boolean;
}

function getDefaultApps(): UserDockApp[] {
  return DOCK.apps.map(a => ({
    id: a.id,
    name: a.label,
    command: a.command,
    args: a.args,
    iconName: a.iconName,
  }));
}

export const DEFAULT_DOCK_CONFIG: UserDockConfig = {
  version: 1,
  apps: getDefaultApps(),
  showAll: false,
  gap: 28,
  iconSize: 40,
  style: 'classic',
  magnify: 1.18,
  labels: true,
};

function findUserName(uid: number): string | null {
  try {
    const line = fs.readFileSync('/etc/passwd', 'utf8')
      .split('\n')
      .find(l => l.split(':')[2] === String(uid));
    return line ? line.split(':')[0] : null;
  } catch {
    return null;
  }
}

export function findSessionUserHome(): string {
  if (process.env.TOUCHBAR_USER_HOME) return process.env.TOUCHBAR_USER_HOME;
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  if (uid !== 0 && process.env.HOME) {
    return process.env.HOME;
  }
  const sudoUser = process.env.SUDO_USER;
  if (sudoUser && sudoUser !== 'root') {
    return `/home/${sudoUser}`;
  }
  const sudoUid = process.env.SUDO_UID;
  if (sudoUid && sudoUid !== '0') {
    const user = findUserName(Number(sudoUid));
    if (user) return `/home/${user}`;
  }
  const runtime = findUserRuntimeDir();
  if (runtime) {
    const ownerUid = Number(path.basename(runtime));
    if (ownerUid > 0) {
      const user = findUserName(ownerUid);
      if (user) return `/home/${user}`;
    }
  }
  return os.homedir();
}

export function getDockConfigPath(): string {
  if (process.env.TOUCHBAR_DOCK_JSON) return process.env.TOUCHBAR_DOCK_JSON;
  if (process.env.XDG_CONFIG_HOME && process.getuid?.() !== 0) {
    return path.join(process.env.XDG_CONFIG_HOME, 'touchbar-control', 'dock.json');
  }
  const home = findSessionUserHome();
  return path.join(home, '.config', 'touchbar-control', 'dock.json');
}

export function validateDockConfig(raw: unknown): UserDockConfig {
  if (typeof raw !== 'object' || raw === null) {
    return { ...DEFAULT_DOCK_CONFIG, apps: getDefaultApps() };
  }

  const obj = raw as Record<string, unknown>;
  const version = typeof obj.version === 'number' ? obj.version : 1;
  const showAll = typeof obj.showAll === 'boolean' ? obj.showAll : false;
  const gap = typeof obj.gap === 'number' && Number.isFinite(obj.gap) ? clamp(obj.gap, 8, 48) : 28;
  const iconSize = typeof obj.iconSize === 'number' && Number.isFinite(obj.iconSize) ? clamp(obj.iconSize, 28, 52) : 40;
  const style = obj.style === 'glass' ? 'glass' : 'classic';
  const magnify = typeof obj.magnify === 'number' && Number.isFinite(obj.magnify) ? clamp(Math.round(obj.magnify * 100) / 100, 1.0, 1.4) : 1.18;
  const labels = typeof obj.labels === 'boolean' ? obj.labels : true;

  let apps: UserDockApp[] = [];
  if (Array.isArray(obj.apps)) {
    for (const a of obj.apps) {
      if (typeof a === 'object' && a !== null && typeof (a as any).id === 'string') {
        const item = a as Record<string, unknown>;
        apps.push({
          id: String(item.id),
          name: typeof item.name === 'string' ? item.name : undefined,
          command: typeof item.command === 'string' ? item.command : undefined,
          args: Array.isArray(item.args) ? item.args.filter((x): x is string => typeof x === 'string') : undefined,
          iconName: typeof item.iconName === 'string' ? item.iconName : undefined,
        });
      }
    }
  }

  if (apps.length === 0) {
    apps = getDefaultApps();
  }

  return { version, apps, showAll, gap, iconSize, style, magnify, labels };
}

export function loadDockConfig(filePath: string = getDockConfigPath()): UserDockConfig {
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_DOCK_CONFIG, apps: getDefaultApps() };
    }
    const content = fs.readFileSync(filePath, 'utf8');
    return validateDockConfig(JSON.parse(content));
  } catch (err) {
    log.warn('cannot read dock.json, falling back to defaults:', err instanceof Error ? err.message : err);
    return { ...DEFAULT_DOCK_CONFIG, apps: getDefaultApps() };
  }
}

export function saveDockConfig(cfg: UserDockConfig, filePath: string = getDockConfigPath()): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpFile = `${filePath}.tmp.${Date.now()}`;
  const bakFile = `${filePath}.bak`;

  const validated = validateDockConfig(cfg);
  fs.writeFileSync(tmpFile, JSON.stringify(validated, null, 2) + '\n', 'utf8');

  try {
    if (fs.existsSync(filePath)) {
      fs.copyFileSync(filePath, bakFile);
    }
  } catch {}

  fs.renameSync(tmpFile, filePath);
}

// ── In-Memory Store & Subscription ──────────────────────────────────────────

let currentDockConfig: UserDockConfig = loadDockConfig();
const listeners = new Set<(cfg: UserDockConfig) => void>();

export function getDockConfig(): UserDockConfig {
  return currentDockConfig;
}

export function setDockConfig(cfg: UserDockConfig): void {
  currentDockConfig = validateDockConfig(cfg);
  for (const listener of listeners) {
    try { listener(currentDockConfig); } catch {}
  }
}

export function onDockConfigChange(fn: (cfg: UserDockConfig) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useDockConfig(): UserDockConfig {
  const [cfg, setCfg] = useState<UserDockConfig>(() => getDockConfig());

  useEffect(() => {
    return onDockConfigChange(updated => setCfg(updated));
  }, []);

  return cfg;
}

// ── Directory Watcher for Live Reload ───────────────────────────────────────

export function startDockWatcher(filePath: string = getDockConfigPath()): () => void {
  const dir = path.dirname(filePath);
  const targetName = path.basename(filePath);

  let watcher: fs.FSWatcher | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const reload = () => {
    if (stopped) return;
    try {
      const next = loadDockConfig(filePath);
      log.info('dock.json updated live (apps count:', next.apps.length, 'gap:', next.gap, 'iconSize:', next.iconSize, ')');
      setDockConfig(next);
    } catch (e) {
      log.warn('failed to reload dock.json:', e instanceof Error ? e.message : e);
    }
  };

  const setupWatch = () => {
    if (stopped) return;
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      watcher = fs.watch(dir, (_event, filename) => {
        if (!filename || filename === targetName || filename.startsWith(targetName)) {
          if (debounceTimer) clearTimeout(debounceTimer);
          debounceTimer = setTimeout(reload, 80);
        }
      });
      watcher.on('error', () => {
        // Directory watch error; retry after delay
        try { watcher?.close(); } catch {}
        watcher = null;
        if (!stopped) setTimeout(setupWatch, 2000);
      });
    } catch {
      if (!stopped) setTimeout(setupWatch, 2000);
    }
  };

  setupWatch();

  return () => {
    stopped = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    try { watcher?.close(); } catch {}
  };
}
