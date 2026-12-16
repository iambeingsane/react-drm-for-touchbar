import { useEffect, useState } from 'react';
import { openBus } from '@/lib/utils/dbusSafe';
import { subscribeSystemLock } from '@/lib/lock/store';
import { createTouchIdDisplay } from '../services/touchIdDisplayState';
import { watchTouchIdPrompt } from '../services/touchIdPrompt';

// Only the passive prompt and the optional, validated daemon-authored result
// can enter this store. A vanished prompt is not an authentication result.
export type TouchIdState = 'idle' | 'waiting' | 'pending' | 'scanning' | 'matched' | 'retry' | 'failed';

class TouchIdStore {
  private listeners = new Set<(state: TouchIdState) => void>();
  private current: TouchIdState = 'idle';
  private stopWatching: (() => void) | undefined;

  private start(): () => void {
    const display = createTouchIdDisplay(state => {
      this.current = state;
      for (const subscriber of this.listeners) {
        try { subscriber(state); } catch { /* one subscriber cannot stop the watcher */ }
      }
    });
    const stopSession = subscribeSystemLock(state => display.sessionChanged(state.sessionId));
    const stopPrompt = watchTouchIdPrompt(
      () => openBus('system', 'touchid'),
      state => display.prompt(state === 'waiting'),
      { onSourceReset: display.sourceReset },
    );
    return () => {
      display.stop();
      stopPrompt();
      stopSession();
    };
  }

  get(): TouchIdState {
    return this.current;
  }

  subscribe(listener: (state: TouchIdState) => void): () => void {
    this.listeners.add(listener);
    listener(this.current);
    this.stopWatching ??= this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size !== 0) return;
      this.stopWatching?.();
      this.stopWatching = undefined;
      this.current = 'idle';
    };
  }
}

/** Lock and unlocked pages share one connection while the indicator is visible. */
export const touchIdStore = new TouchIdStore();

export function useTouchIdPrompt(): TouchIdState {
  const [state, setState] = useState<TouchIdState>(() => touchIdStore.get());
  useEffect(() => touchIdStore.subscribe(setState), []);
  return state;
}
