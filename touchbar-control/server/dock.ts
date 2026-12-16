import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appIconSource } from 'react-drm';
import { APP_DIR, userConfigDir } from './config.ts';

export interface UserDockApp {
  id: string;
  name?: string;
  command?: string;
  args?: string[];
  iconName?: string;
  iconSrc?: string | null;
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

export interface AppInfo {
  id: string;
  name: string;
  iconSrc: string | null;
  command: string;
  args: string[];
}

export const getDockJsonPath = () => path.join(userConfigDir(), 'dock.json');

let appsModulePromise: Promise<{ getInstalledApps: () => AppInfo[] }> | null = null;
async function getAppsModule() {
  appsModulePromise ??= import(pathToFileURL(path.join(APP_DIR, 'lib', 'services', 'apps.ts')).href);
  return appsModulePromise;
}

let dockStorePromise: Promise<{
  loadDockConfig: (file?: string) => UserDockConfig;
  saveDockConfig: (cfg: UserDockConfig, file?: string) => void;
  DEFAULT_DOCK_CONFIG: UserDockConfig;
  validateDockConfig: (raw: unknown) => UserDockConfig;
}> | null = null;
async function getDockStoreModule() {
  dockStorePromise ??= import(pathToFileURL(path.join(APP_DIR, 'lib', 'services', 'dockStore.ts')).href);
  return dockStorePromise;
}

const GITHUB_SVG = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 496 512" fill="%23ffffff"><path d="M165.9 397.4c0 2-2.3 3.6-5.2 3.6-3.3.3-5.6-1.3-5.6-3.6 0-2 2.3-3.6 5.2-3.6 3-.3 5.6 1.3 5.6 3.6zm-31.1-4.5c-.7 2 1.3 4.3 4.3 4.9 2.6 1 5.6 0 6.2-2s-1.3-4.3-4.3-5.2c-2.6-.7-5.5.3-6.2 2.3zm44.2-1.7c-2.9.7-4.9 2.6-4.6 4.9.3 2 2.9 3.3 5.9 2.6 2.9-.7 4.9-2.6 4.6-4.6-.3-1.9-3-3.2-5.9-2.9zM244.8 8C106.1 8 0 113.3 0 252c0 110.9 69.8 205.8 169.5 239.2 12.8 2.3 17.3-5.6 17.3-12.1 0-6.2-.3-40.4-.3-61.4 0 0-70 15-84.7-29.8 0 0-11.4-29.1-27.8-36.6 0 0-22.9-15.7 1.6-15.4 0 0 24.9 2 38.6 25.8 21.9 38.6 58.6 27.5 72.9 20.9 2.3-16 8.8-27.1 16-33.7-55.9-6.2-112.3-14.3-112.3-110.5 0-27.5 7.6-41.3 23.6-58.9-2.6-6.5-11.1-33.3 2.6-67.9 20.9-6.5 69 27 69 27 20-5.6 41.5-8.5 62.8-8.5s42.8 2.9 62.8 8.5c0 0 48.1-33.6 69-27 13.7 34.7 5.2 61.4 2.6 67.9 16 17.7 25.8 31.5 25.8 58.9 0 96.5-58.9 104.2-114.8 110.5 9.2 7.9 17 22.9 17 46.4 0 33.7-.3 75.4-.3 83.6 0 6.5 4.6 14.4 17.3 12.1C428.2 457.8 496 362.9 496 252 496 113.3 383.5 8 244.8 8zM97.2 352.9c-1.3 1-1 3.3.7 5.2 1.6 1.6 3.9 2.3 5.2 1 1.3-1 1-3.3-.7-5.2-1.6-1.6-3.9-2.3-5.2-1zm-10.8-8.1c-.7 1.3.3 2.9 2.3 3.9 1.6 1 3.6.7 4.3-.7.7-1.3-.3-2.9-2.3-3.9-2-.6-3.6-.3-4.3.7zm32.4 35.6c-1.6 1.3-1 4.3 1.3 6.2 2.3 2.3 5.2 2.6 6.5 1 1.3-1.3.7-4.3-1.3-6.2-2.2-2.3-5.2-2.6-6.5-1zm-11.4-14.7c-1.6 1-1.6 3.6 0 5.9 1.6 2.3 4.3 3.3 5.6 2.3 1.6-1.3 1.6-3.9 0-6.2-1.4-2.3-4-3.3-5.6-2z"/></svg>';

export function resolveIconForApp(id: string, iconName?: string, command?: string): string | null {
  if (id === 'github' || iconName === 'github' || (command && command.includes('github.com'))) {
    return GITHUB_SVG;
  }
  const candidates: string[] = [];
  if (iconName) candidates.push(iconName);
  if (command) candidates.push(path.basename(command));
  if (id === 'terminal' || command === 'ghostty') {
    candidates.push('com.mitchellh.ghostty', 'utilities-terminal', 'terminal');
  }
  for (const name of candidates) {
    try {
      const src = appIconSource(name);
      if (src) return src;
    } catch {}
  }
  return null;
}

export function toServedIconUrl(src: string | null | undefined): string | null {
  if (!src) return null;
  if (src.startsWith('data:') || src.startsWith('http://') || src.startsWith('https://')) return src;
  return `/api/dock/icon?path=${encodeURIComponent(src)}`;
}

export async function readDockData(filePath: string = getDockJsonPath()) {
  const store = await getDockStoreModule();
  const cfg = store.loadDockConfig(filePath);

  let installed: AppInfo[] = [];
  try {
    const appsMod = await getAppsModule();
    installed = appsMod.getInstalledApps();
  } catch {
    installed = [];
  }

  const installedMap = new Map<string, AppInfo>();
  for (const inst of installed) {
    installedMap.set(inst.id.toLowerCase(), inst);
    if (inst.command) {
      installedMap.set(path.basename(inst.command).toLowerCase(), inst);
    }
  }

  const chosen = cfg.apps.map(a => {
    const inst = installedMap.get(a.id.toLowerCase()) ?? (a.command ? installedMap.get(path.basename(a.command).toLowerCase()) : undefined);
    let resolvedIcon = inst?.iconSrc ?? null;
    if (!resolvedIcon) {
      resolvedIcon = resolveIconForApp(a.id, a.iconName, a.command);
    }
    return {
      id: a.id,
      name: a.name ?? inst?.name ?? a.id,
      command: a.command ?? inst?.command ?? '',
      args: a.args ?? inst?.args,
      iconName: a.iconName,
      iconSrc: toServedIconUrl(resolvedIcon),
    };
  });

  return {
    chosen,
    installed: installed.map(a => ({
      ...a,
      iconSrc: toServedIconUrl(a.iconSrc),
    })),
    showAll: cfg.showAll,
    gap: cfg.gap,
    iconSize: cfg.iconSize,
    style: cfg.style,
    magnify: cfg.magnify,
    labels: cfg.labels,
  };
}

export async function writeDockData(body: unknown, filePath: string = getDockJsonPath()): Promise<UserDockConfig> {
  const store = await getDockStoreModule();
  const current = store.loadDockConfig(filePath);

  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const merged: UserDockConfig = {
    version: 1,
    apps: Array.isArray(raw.apps) ? (raw.apps as UserDockApp[]) : current.apps,
    showAll: typeof raw.showAll === 'boolean' ? raw.showAll : current.showAll,
    gap: typeof raw.gap === 'number' && Number.isFinite(raw.gap) ? raw.gap : current.gap,
    iconSize: typeof raw.iconSize === 'number' && Number.isFinite(raw.iconSize) ? raw.iconSize : current.iconSize,
    style: raw.style === 'glass' ? 'glass' : (raw.style === 'classic' ? 'classic' : current.style),
    magnify: typeof raw.magnify === 'number' && Number.isFinite(raw.magnify) ? raw.magnify : current.magnify,
    labels: typeof raw.labels === 'boolean' ? raw.labels : current.labels,
  };

  store.saveDockConfig(merged, filePath);
  return store.loadDockConfig(filePath);
}
