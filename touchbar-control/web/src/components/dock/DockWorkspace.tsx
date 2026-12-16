import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from 'lucide-react';
import LiveBar from '@/components/bar/LiveBar.tsx';
import ScreenPicker from '@/components/app/ScreenPicker.tsx';
import AppPicker from '@/components/app/AppPicker.tsx';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import type { Editor } from '@/lib/useEditor.ts';

export interface DockAppItem {
  id: string;
  name?: string;
  command?: string;
  args?: string[];
  iconSrc?: string | null;
}

export interface DockData {
  chosen: DockAppItem[];
  installed: DockAppItem[];
  showAll: boolean;
  gap: number;
  iconSize: number;
  style: 'classic' | 'glass';
  magnify: number;
  labels: boolean;
}

export default function DockWorkspace({ editor }: { editor: Editor }) {
  const [data, setData] = useState<DockData | null>(null);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try {
      const res = await fetch('/api/dock');
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch (e) {
      console.error('failed to load dock settings:', e);
    }
  };

  useEffect(() => {
    load();
    // Switch sandbox to dock screen when on dock page
    if (editor.screen.current !== 'dock') {
      void editor.goScreen('dock');
    }
  }, []);

  const save = async (patch: Partial<DockData>) => {
    if (!data) return;
    const next: DockData = { ...data, ...patch };
    setData(next);
    setSaving(true);
    try {
      await fetch('/api/dock', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apps: next.chosen,
          showAll: next.showAll,
          gap: next.gap,
          iconSize: next.iconSize,
          style: next.style,
          magnify: next.magnify,
          labels: next.labels,
        }),
      });
    } catch (e) {
      console.error('failed to save dock settings:', e);
    } finally {
      setSaving(false);
    }
  };

  const chosenIds = useMemo(() => {
    return new Set((data?.chosen ?? []).map(a => a.id.toLowerCase()));
  }, [data?.chosen]);

  const filteredInstalled = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    if (!q) return data.installed;
    return data.installed.filter(a =>
      (a.name ?? a.id).toLowerCase().includes(q) || (a.command ?? '').toLowerCase().includes(q),
    );
  }, [data?.installed, search]);

  const addApp = (app: DockAppItem) => {
    if (!data) return;
    const chosen = [...data.chosen, app];
    save({ chosen });
  };

  const removeApp = (id: string) => {
    if (!data) return;
    const chosen = data.chosen.filter(a => a.id !== id);
    save({ chosen });
  };

  const moveApp = (fromIndex: number, toIndex: number) => {
    if (!data) return;
    if (toIndex < 0 || toIndex >= data.chosen.length) return;
    const chosen = [...data.chosen];
    const [moved] = chosen.splice(fromIndex, 1);
    chosen.splice(toIndex, 0, moved);
    save({ chosen });
  };

  if (!data) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-muted-foreground">
        Loading dock settings…
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6 lg:p-8" data-dock-scroll-container>
      {/* Live Bar Preview Card */}
      <Card className="shrink-0">
        <CardHeader>
          <CardTitle className="text-xl">Dock Preview</CardTitle>
          <CardDescription className="text-base">
            Live preview of your Touch Bar dock — swipe or tap directly on it.
          </CardDescription>
          <CardAction className="flex flex-wrap items-center justify-end gap-2">
            <ScreenPicker editor={editor} />
            <AppPicker editor={editor} />
          </CardAction>
        </CardHeader>
        <CardContent>
          <LiveBar />
        </CardContent>
      </Card>

      {/* Dock Controls Card */}
      <Card className="shrink-0" data-dock-config-card>
        <CardHeader>
          <CardTitle>Dock Configuration</CardTitle>
          <CardDescription>
            Customize icon sizing, spacing, and manage your chosen dock applications.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Style Selector */}
            <div className="flex flex-col gap-2 rounded-lg border p-4">
              <div className="flex items-center justify-between">
                <Label className="font-medium">Dock Style</Label>
                <Badge variant={data.style === 'glass' ? 'default' : 'outline'}>
                  {data.style === 'glass' ? 'Glass' : 'Classic'}
                </Badge>
              </div>
              <div className="flex gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant={data.style === 'classic' ? 'default' : 'outline'}
                  className="flex-1"
                  data-style-classic
                  onClick={() => save({ style: 'classic' })}
                >
                  Classic
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={data.style === 'glass' ? 'default' : 'outline'}
                  className="flex-1"
                  data-style-glass
                  onClick={() => save({ style: 'glass' })}
                >
                  Glass
                </Button>
              </div>
              <span className="text-xs text-muted-foreground">
                {data.style === 'glass' ? 'Translucent sheen with finger-scrub magnification' : 'Classic Plank-style centered dock'}
              </span>
            </div>

            {/* Spacing Slider */}
            <div className="flex flex-col gap-2 rounded-lg border p-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="gap-slider" className="font-medium">Icon Spacing</Label>
                <Badge variant="outline">{data.gap} px</Badge>
              </div>
              <input
                id="gap-slider"
                data-gap-slider
                type="range"
                min="8"
                max="48"
                step="1"
                value={data.gap}
                onChange={e => save({ gap: Number(e.target.value) })}
                className="accent-primary h-2 w-full cursor-pointer appearance-none rounded-lg bg-secondary"
              />
              <span className="text-xs text-muted-foreground">Normal distance between icons on the bar</span>
            </div>

            {/* Icon Size Slider */}
            <div className="flex flex-col gap-2 rounded-lg border p-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="size-slider" className="font-medium">Icon Size</Label>
                <Badge variant="outline">{data.iconSize} px</Badge>
              </div>
              <input
                id="size-slider"
                data-size-slider
                type="range"
                min="28"
                max="52"
                step="1"
                value={data.iconSize}
                onChange={e => save({ iconSize: Number(e.target.value) })}
                className="accent-primary h-2 w-full cursor-pointer appearance-none rounded-lg bg-secondary"
              />
              <span className="text-xs text-muted-foreground">Display size of app icons</span>
            </div>
          </div>

          {/* Glass Dock specific options & Show All Apps */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Magnification Slider */}
            <div className={`flex flex-col gap-2 rounded-lg border p-4 ${data.style !== 'glass' ? 'opacity-50' : ''}`}>
              <div className="flex items-center justify-between">
                <Label htmlFor="magnify-slider" className="font-medium">Magnification</Label>
                <Badge variant="outline">{data.magnify.toFixed(2)}×</Badge>
              </div>
              <input
                id="magnify-slider"
                data-magnify-slider
                type="range"
                min="1.0"
                max="1.4"
                step="0.02"
                disabled={data.style !== 'glass'}
                value={data.magnify}
                onChange={e => save({ magnify: Number(e.target.value) })}
                className="accent-primary h-2 w-full cursor-pointer appearance-none rounded-lg bg-secondary"
              />
              <span className="text-xs text-muted-foreground">Hover scale under finger (Glass mode)</span>
            </div>

            {/* In-Bar App Labels Switch */}
            <div className={`flex flex-col justify-between gap-2 rounded-lg border p-4 ${data.style !== 'glass' ? 'opacity-50' : ''}`}>
              <div className="flex items-center justify-between">
                <Label htmlFor="labels-switch" className="font-medium">In-Bar Name Labels</Label>
                <Switch
                  id="labels-switch"
                  data-labels-switch
                  disabled={data.style !== 'glass'}
                  checked={data.labels}
                  onCheckedChange={v => save({ labels: v })}
                />
              </div>
              <span className="text-xs text-muted-foreground">
                Sliding title pill in bar while scrubbing (Glass mode)
              </span>
            </div>

            {/* Show All Apps Switch */}
            <div className="flex flex-col justify-between gap-2 rounded-lg border p-4">
              <div className="flex items-center justify-between">
                <Label htmlFor="show-all" className="font-medium">Show All Apps</Label>
                <Switch
                  id="show-all"
                  data-show-all-switch
                  checked={data.showAll}
                  onCheckedChange={v => save({ showAll: v })}
                />
              </div>
              <span className="text-xs text-muted-foreground">
                Append all installed desktop apps after your chosen apps
              </span>
            </div>
          </div>

          {/* Two-Column App Management */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-2">
            {/* Column 1: In Your Dock */}
            <div className="flex flex-col gap-3 rounded-lg border p-4" data-dock-chosen>
              <div className="flex items-center justify-between border-b pb-3">
                <h3 className="font-semibold text-base">In your dock ({data.chosen.length})</h3>
                <span className="text-xs text-muted-foreground">Order from left to right</span>
              </div>
              <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto pr-1 dark-scrollbar">
                {data.chosen.length === 0 ? (
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    No apps in your dock yet. Add apps from the list on the right.
                  </div>
                ) : (
                  data.chosen.map((app, idx) => (
                    <div
                      key={app.id}
                      data-chosen-app={app.id}
                      className="flex items-center justify-between gap-3 rounded-md border bg-card p-2.5 transition-colors hover:bg-accent/40"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {app.iconSrc ? (
                          <img src={app.iconSrc} alt="" className="size-7 shrink-0 rounded object-contain" />
                        ) : (
                          <div className="size-7 shrink-0 rounded bg-primary/20 flex items-center justify-center font-bold text-xs">
                            {(app.name ?? app.id).charAt(0).toUpperCase()}
                          </div>
                        )}
                        <span className="truncate font-medium text-sm">{app.name ?? app.id}</span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          disabled={idx === 0}
                          onClick={() => moveApp(idx, idx - 1)}
                          title="Move up"
                          data-move-up={app.id}
                        >
                          <ArrowUpIcon className="size-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7"
                          disabled={idx === data.chosen.length - 1}
                          onClick={() => moveApp(idx, idx + 1)}
                          title="Move down"
                          data-move-down={app.id}
                        >
                          <ArrowDownIcon className="size-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7 text-muted-foreground hover:text-destructive"
                          onClick={() => removeApp(app.id)}
                          title="Remove from dock"
                          data-remove-app={app.id}
                        >
                          <XIcon className="size-4" />
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Column 2: Installed Apps */}
            <div className="flex flex-col gap-3 rounded-lg border p-4" data-dock-installed>
              <div className="flex items-center justify-between border-b pb-3">
                <h3 className="font-semibold text-base">Installed apps ({filteredInstalled.length})</h3>
                <div className="relative w-48">
                  <SearchIcon className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
                  <Input
                    placeholder="Search apps…"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    className="h-8 pl-8 text-xs"
                    data-search-apps
                  />
                </div>
              </div>
              <div className="flex flex-col gap-2 max-h-[420px] overflow-y-auto pr-1 dark-scrollbar">
                {filteredInstalled.length === 0 ? (
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    No apps matching "{search}".
                  </div>
                ) : (
                  filteredInstalled.map(app => {
                    const isAdded = chosenIds.has(app.id.toLowerCase());
                    return (
                      <div
                        key={app.id}
                        data-installed-app={app.id}
                        className="flex items-center justify-between gap-3 rounded-md border bg-card p-2.5 transition-colors hover:bg-accent/40"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {app.iconSrc ? (
                            <img src={app.iconSrc} alt="" className="size-7 shrink-0 rounded object-contain" />
                          ) : (
                            <div className="size-7 shrink-0 rounded bg-secondary flex items-center justify-center font-bold text-xs">
                              {(app.name ?? app.id).charAt(0).toUpperCase()}
                            </div>
                          )}
                          <span className="truncate font-medium text-sm">{app.name}</span>
                        </div>
                        <Button
                          size="sm"
                          variant={isAdded ? 'secondary' : 'default'}
                          disabled={isAdded}
                          onClick={() => addApp(app)}
                          className="h-7 text-xs px-2.5"
                          data-add-app={app.id}
                        >
                          {isAdded ? (
                            'Added'
                          ) : (
                            <>
                              <PlusIcon className="mr-1 size-3" />
                              Add
                            </>
                          )}
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
