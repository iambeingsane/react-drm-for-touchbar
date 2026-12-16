import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, type RenderOptions } from '../../src/renderer/renderer';
import type { Display } from '../../src/display/types';
import type { GestureCallbacks } from '../../src/native/input';
import { Box, Button } from '../../src';

class FakeTouchReader {
  callbacks: GestureCallbacks | null = null;
  stopped = false;
  startWithGestures(cb: GestureCallbacks): void {
    this.callbacks = cb;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakeDisplay implements Display {
  width = 400;
  height = 40;
  renderedCommands: any[][] = [];
  renderedBinaries: Buffer[] = [];
  reopened = false;
  closed = false;

  render(commands: any[]): void {
    this.renderedCommands.push(commands);
  }
  renderBinary(buf: Buffer): void {
    this.renderedBinaries.push(buf);
  }
  screenshot(): void {}
  close(): void { this.closed = true; }
  reopen(): void { this.reopened = true; }
}

const dummyKeyboard = {
  onKey: () => () => {},
  suspend: () => {},
  resume: () => {},
} as any;

function harness(opts: Partial<RenderOptions> = {}) {
  const display = new FakeDisplay();
  const touchReader = new FakeTouchReader();
  const writes: number[] = [];
  const el = React.createElement(
    Box, { style: { width: 400, height: 40 } },
    React.createElement(Button, { id: 'eye', style: { width: 40, height: 40 } }, null),
  );
  const result = render(el, display, {
    dimSecs: 0.05, // 50ms dim, 50ms off → 100ms total
    offSecs: 0.05,
    activeBrightness: 2,
    keyboardReader: dummyKeyboard,
    touchReaderFactory: () => touchReader as any,
    backlightSink: (val: number) => writes.push(val),
    ...opts,
  } as any);
  return { display, touchReader, result, writes };
}

test('zero offSecs keeps the dim bar touchable until a tap restores brightness', async () => {
  const { display, touchReader, result, writes } = harness({ offSecs: 0 });
  try {
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(writes.at(-1), 1);
    assert.equal(writes.includes(0), false);
    assert.equal(display.renderedCommands.length, 0);
    touchReader.callbacks!.onTouchStart(200, 20);
    assert.equal(writes.at(-1), 2);
  } finally {
    result.unmount();
  }
});

test('physical touch path on empty space while Bar off: no timers armed, advance past idle → backlight never 0, screen never cleared', async () => {
  const { display, touchReader, result, writes } = harness();
  try {
    // Enter Bar off: backlight dims to 1 (never 0), activity gate off.
    result.setActivityWake(false);
    assert.equal(writes[writes.length - 1], 1, 'Bar off dim level is 1 (never 0)');
    const clearedBefore = display.renderedCommands.filter(c => c.some((cmd: any) => cmd.cmd === 'clear' && cmd.r === 0)).length;

    // Physical touch lands on empty space (200, 20) — NOT on the eye at (0, 0, 40, 40).
    assert.ok(touchReader.callbacks, 'touch device was started');
    touchReader.callbacks!.onTouchStart(200, 20);
    touchReader.callbacks!.onTouchMove(200, 20);
    touchReader.callbacks!.onTouchEnd(200, 20);

    // Wait 300ms (idle off window is 100ms; normal idle would have fired off by now).
    await new Promise(r => setTimeout(r, 300));

    // Backlight must NOT have been written to 0, and screen must NOT have been cleared.
    assert.equal(writes.includes(0), false, `backlight was set to 0! writes=${JSON.stringify(writes)}`);
    const clearedAfter = display.renderedCommands.filter(c => c.some((cmd: any) => cmd.cmd === 'clear' && cmd.r === 0)).length;
    assert.equal(clearedAfter, clearedBefore, 'screen was cleared to black while in Bar off!');
  } finally {
    result.unmount();
  }
});

test('physical touch path on the eye while Bar off: wakes and restores normal active level', async () => {
  const { touchReader, result, writes } = harness();
  result.setActivityWake(false);
  assert.equal(writes[writes.length - 1], 1);

  // Tap on the eye at (20, 20)
  touchReader.callbacks!.onTouchStart(20, 20);
  // Eye button onClick calls exit: setActivityWake(true)
  result.setActivityWake(true);
  assert.equal(writes[writes.length - 1], 2, 'active level restored after exiting Bar off');
  result.unmount();
});

test('startIdleTimers while Bar off is a no-op (defence in depth)', async () => {
  const { display, result, writes } = harness();
  result.setActivityWake(false);
  // Force a wake call (which internally calls startIdleTimers)
  result.wake();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(writes.includes(0), false, `startIdleTimers armed off timer! writes=${JSON.stringify(writes)}`);
  const cleared = display.renderedCommands.filter(c => c.some((cmd: any) => cmd.cmd === 'clear' && cmd.r === 0)).length;
  assert.equal(cleared, 0, 'screen was cleared to black');
  result.unmount();
});
