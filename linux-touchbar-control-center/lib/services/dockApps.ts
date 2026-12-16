import path from 'node:path';
import type { DockApp } from '../utils/configLoader';
import type { AppInfo } from './apps';
import type { UserDockApp } from './dockStore';
import { appIconSource } from 'react-drm';

export type DockItemKind = 'pinned' | 'divider' | 'app';

export interface DockItem {
  kind: DockItemKind;
  id: string;
  name: string;
  command: string;
  args?: string[];
  icon?: React.ComponentType<{ size: number; color?: string }>;
  iconName?: string;
  iconSrc?: string | null;
  color?: string;
  matchClass?: string[];
}

export function buildDockItems(
  chosenApps: (DockApp | UserDockApp)[],
  installedApps: AppInfo[],
  showAll = false,
  pinnedDefaults: DockApp[] = [],
  resolveIcon: (nameOrCmd: string) => string | null = (s: string) => appIconSource(s),
): DockItem[] {
  const items: DockItem[] = [];
  const chosenCommands = new Set<string>();
  const chosenIds = new Set<string>();

  const pinnedMap = new Map<string, DockApp>();
  for (const p of pinnedDefaults) {
    pinnedMap.set(p.id.toLowerCase(), p);
    pinnedMap.set(path.basename(p.command).toLowerCase(), p);
  }

  const installedMap = new Map<string, AppInfo>();
  for (const inst of installedApps) {
    installedMap.set(inst.id.toLowerCase(), inst);
    installedMap.set(path.basename(inst.command).toLowerCase(), inst);
  }

  for (const app of chosenApps) {
    const idKey = app.id.toLowerCase();
    const cmdKey = app.command ? path.basename(app.command).toLowerCase() : '';
    const pinnedMatch = pinnedMap.get(idKey) ?? (cmdKey ? pinnedMap.get(cmdKey) : undefined);
    const instMatch = installedMap.get(idKey) ?? (cmdKey ? installedMap.get(cmdKey) : undefined);

    const command = app.command ?? pinnedMatch?.command ?? instMatch?.command ?? '';
    const args = app.args ?? pinnedMatch?.args ?? instMatch?.args;
    const name = (app as any).label ?? (app as any).name ?? pinnedMatch?.label ?? instMatch?.name ?? app.id;
    const icon = pinnedMatch?.icon ?? (app as any).icon;
    const iconName = (app as any).iconName ?? pinnedMatch?.iconName;
    const iconSrc = instMatch?.iconSrc ?? resolveIcon(iconName ?? command);
    const color = pinnedMatch?.color ?? (app as any).color;
    const matchClass = pinnedMatch?.matchClass ?? (command ? [path.basename(command)] : undefined);

    if (command) {
      chosenCommands.add(path.basename(command).toLowerCase());
    }
    chosenIds.add(app.id.toLowerCase().replace(/\.desktop$/, ''));

    items.push({
      kind: 'pinned',
      id: app.id,
      name,
      command,
      args,
      icon,
      iconName,
      iconSrc,
      color,
      matchClass,
    });
  }

  if (!showAll) {
    return items;
  }

  // Divider item before extra installed apps
  items.push({
    kind: 'divider',
    id: '__dock_divider__',
    name: '',
    command: '',
  });

  // Installed apps: skip duplicates of chosen apps, maintain A-Z sort
  for (const app of installedApps) {
    const cmd = path.basename(app.command.trim()).toLowerCase();
    const id = app.id.trim().toLowerCase().replace(/\.desktop$/, '');
    if (chosenCommands.has(cmd) || chosenIds.has(id)) {
      continue;
    }

    items.push({
      kind: 'app',
      id: app.id,
      name: app.name,
      command: app.command,
      args: app.args,
      iconSrc: app.iconSrc,
      matchClass: [cmd],
    });
  }

  return items;
}

export interface WindowRange {
  start: number;
  end: number;
}

/** Calculate which item indices are within the visible window [scrollX, scrollX + viewportWidth] +/- buffer */
export function computeWindowRange(
  positions: { left: number; width: number }[],
  scrollX: number,
  viewportWidth: number,
  bufferPx = 150,
): WindowRange {
  if (positions.length === 0) return { start: 0, end: -1 };
  const minX = scrollX - bufferPx;
  const maxX = scrollX + viewportWidth + bufferPx;

  let start = 0;
  while (start < positions.length && positions[start].left + positions[start].width < minX) {
    start++;
  }

  let end = start;
  while (end + 1 < positions.length && positions[end + 1].left <= maxX) {
    end++;
  }

  return {
    start: Math.min(start, positions.length - 1),
    end: Math.min(end, positions.length - 1),
  };
}
