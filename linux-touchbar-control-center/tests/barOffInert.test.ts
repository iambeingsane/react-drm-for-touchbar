import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, type RenderOptions } from '../../src/renderer/renderer';
import { loadYogaEngine } from '../../src/scene/layout-yoga';
import type { Display } from '../../src/display/types';
import type { GestureCallbacks } from '../../src/native/input';
import { Box, Button, SwipeZone } from '../../src';

before(async () => {
  await loadYogaEngine();
});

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

function createHarness(
  element: React.ReactElement,
  opts: Partial<RenderOptions> = {},
) {
  const display = new FakeDisplay();
  const touchReader = new FakeTouchReader();
  const writes: number[] = [];
  const result = render(element, display, {
    dimSecs: 0.05,
    offSecs: 0.05,
    activeBrightness: 2,
    keyboardReader: dummyKeyboard,
    touchReaderFactory: () => touchReader as any,
    backlightSink: (val: number) => writes.push(val),
    ...opts,
  } as any);
  return { display, touchReader, result, writes };
}

test('Bar off inert: touching normal buttons does NOT trigger onClick, onTouchStart, or wake', async () => {
  let normalClicked = false;
  let normalTouchStarted = false;
  let eyeClicked = false;

  const el = React.createElement(
    Box, { style: { width: 400, height: 40 } },
    React.createElement(Button, {
      id: 'barOffExit',
      x: 0, y: 0, width: 40, height: 40,
      onClick: () => { eyeClicked = true; },
    }, null),
    React.createElement(Button, {
      id: 'normalBtn',
      x: 40, y: 0, width: 100, height: 40,
      onClick: () => { normalClicked = true; },
      onTouchStart: () => { normalTouchStarted = true; },
    }, null),
  );

  const { touchReader, result, writes } = createHarness(el);
  try {
    await new Promise(r => setTimeout(r, 20));
    // Enter Bar off
    result.setActivityWake(false);
    assert.equal(writes[writes.length - 1], 1, 'Bar off sets backlight to 1');

    // Touch where normal button is located (x=60, y=20)
    assert.ok(touchReader.callbacks);
    touchReader.callbacks!.onTouchStart(60, 20);
    touchReader.callbacks!.onTouchEnd(60, 20);

    // Normal button must NOT fire while in Bar off
    assert.equal(normalClicked, false, 'normal button onClick must NOT fire in Bar off');
    assert.equal(normalTouchStarted, false, 'normal button onTouchStart must NOT fire in Bar off');
    assert.equal(writes[writes.length - 1], 1, 'backlight must NOT wake (must stay 1) on normal button touch');
  } finally {
    result.unmount();
  }
});

test('Bar off inert: swiping across the bar does NOT trigger swipe handlers', async () => {
  let swipedLeft = false;
  let swipedRight = false;

  const el = React.createElement(
    Box, { style: { width: 400, height: 40 } },
    React.createElement(Button, {
      id: 'barOffExit',
      style: { width: 40, height: 40 },
      onClick: () => {},
    }, null),
    React.createElement(SwipeZone, {
      width: 400,
      height: 40,
      style: { width: 400, height: 40 },
      threshold: 50,
      onSwipeLeft: () => { swipedLeft = true; },
      onSwipeRight: () => { swipedRight = true; },
    }, null),
  );

  const { touchReader, result, writes } = createHarness(el);
  try {
    await new Promise(r => setTimeout(r, 20));
    result.setActivityWake(false);
    assert.equal(writes[writes.length - 1], 1);

    // Swipe right from x=100 to x=250 (dx = 150 > 50)
    assert.ok(touchReader.callbacks);
    touchReader.callbacks!.onTouchStart(100, 20);
    touchReader.callbacks!.onTouchMove(180, 20);
    touchReader.callbacks!.onTouchEnd(250, 20);

    assert.equal(swipedRight, false, 'onSwipeRight must NOT fire in Bar off');
    assert.equal(swipedLeft, false, 'onSwipeLeft must NOT fire in Bar off');
    assert.equal(writes[writes.length - 1], 1, 'backlight must stay 1 after swipe');
  } finally {
    result.unmount();
  }
});

test('Bar off inert: long-press on normal button does NOT trigger onLongPress', async () => {
  let longPressed = false;

  const el = React.createElement(
    Box, { style: { width: 400, height: 40, flexDirection: 'row' } },
    React.createElement(Button, {
      id: 'barOffExit',
      style: { width: 40, height: 40 },
      onClick: () => {},
    }, null),
    React.createElement(Button, {
      id: 'longPressBtn',
      style: { width: 100, height: 40 },
      longPressDelay: 50,
      onLongPress: () => { longPressed = true; },
    }, null),
  );

  const { touchReader, result, writes } = createHarness(el);
  try {
    await new Promise(r => setTimeout(r, 20));
    result.setActivityWake(false);
    assert.equal(writes[writes.length - 1], 1);

    // Long press touch down at normal button
    assert.ok(touchReader.callbacks);
    touchReader.callbacks!.onTouchStart(60, 20);
    await new Promise(r => setTimeout(r, 100)); // wait past 50ms delay
    touchReader.callbacks!.onTouchEnd(60, 20);

    assert.equal(longPressed, false, 'onLongPress must NOT fire in Bar off');
    assert.equal(writes[writes.length - 1], 1, 'backlight must stay 1 after long press attempt');
  } finally {
    result.unmount();
  }
});

test('Bar off: tap on eye target DOES wake and trigger exit', async () => {
  let eyeClicked = false;

  const el = React.createElement(
    Box, { style: { width: 400, height: 40, flexDirection: 'row' } },
    React.createElement(Button, {
      id: 'barOffExit',
      style: { width: 40, height: 40 },
      onClick: () => {
        eyeClicked = true;
      },
    }, null),
  );

  const { touchReader, result, writes } = createHarness(el);
  try {
    await new Promise(r => setTimeout(r, 20));
    result.setActivityWake(false);
    assert.equal(writes[writes.length - 1], 1);

    // Tap on eye at (20, 20)
    assert.ok(touchReader.callbacks);
    touchReader.callbacks!.onTouchStart(20, 20);
    touchReader.callbacks!.onTouchEnd(20, 20);

    assert.equal(eyeClicked, true, 'eye onClick must fire in Bar off');
    // Eye button onClick exits Bar off
    result.setActivityWake(true);
    assert.equal(writes[writes.length - 1], 2, 'active level restored after exiting Bar off');
  } finally {
    result.unmount();
  }
});

test('Bar off inert: API touchStart/End on normal button is also dropped (shared path)', async () => {
  let normalClicked = false;

  const el = React.createElement(
    Box, { style: { width: 400, height: 40, flexDirection: 'row' } },
    React.createElement(Button, {
      id: 'barOffExit',
      style: { width: 40, height: 40 },
      onClick: () => {},
    }, null),
    React.createElement(Button, {
      id: 'normalBtn',
      style: { width: 100, height: 40 },
      onClick: () => { normalClicked = true; },
    }, null),
  );

  const { result, writes } = createHarness(el);
  try {
    await new Promise(r => setTimeout(r, 20));
    result.setActivityWake(false);
    assert.equal(writes[writes.length - 1], 1);

    // API touches on normal button at (60, 20)
    result.touchStart(60, 20);
    result.touchEnd(60, 20);

    assert.equal(normalClicked, false, 'API touch must NOT fire normal button onClick');
    assert.equal(writes[writes.length - 1], 1, 'API touch on normal button must NOT wake backlight');
  } finally {
    result.unmount();
  }
});
