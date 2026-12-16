import { useState, useEffect } from 'react';

interface GlobalDemoState {
  __touchbar_dock_demo_index__?: number | null;
  __touchbar_dock_demo_listeners__?: Set<(idx: number | null) => void>;
}

const G = globalThis as unknown as GlobalDemoState;
G.__touchbar_dock_demo_listeners__ ??= new Set<(idx: number | null) => void>();

export function getDemoScrubIndex(): number | null {
  return G.__touchbar_dock_demo_index__ ?? null;
}

export function setDemoScrubIndex(idx: number | null): void {
  G.__touchbar_dock_demo_index__ = idx;
  if (G.__touchbar_dock_demo_listeners__) {
    for (const fn of G.__touchbar_dock_demo_listeners__) {
      try { fn(idx); } catch {}
    }
  }
}

export function useDemoScrubIndex(): number | null {
  const [idx, setIdx] = useState<number | null>(() => getDemoScrubIndex());
  useEffect(() => {
    setIdx(getDemoScrubIndex());
    const listeners = G.__touchbar_dock_demo_listeners__!;
    listeners.add(setIdx);
    return () => { listeners.delete(setIdx); };
  }, []);
  return idx;
}
