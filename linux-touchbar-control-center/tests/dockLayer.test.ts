import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import DockLayer, { layerConfig } from '../app/dock/page';
import { DOCK as BLUEPRINT_DOCK } from '../config.blueprint';
import { buildDockItems } from '../lib/services/dockApps';
import { getInstalledApps } from '../lib/services/apps';

test('DockLayer exports layerConfig with slide animations', () => {
  assert.equal(layerConfig.leaving.outAnim, 'slide-down');
  assert.equal(layerConfig.entering.inAnim, 'slide-up');
});

test('DOCK.gap default in blueprint is 16 px', () => {
  assert.equal(BLUEPRINT_DOCK.gap, 16, 'default dock gap must be 16 px in repo blueprint');
});

test('DockLayer instantiates properly', () => {
  const el = React.createElement(DockLayer, { width: 2170, height: 60 });
  assert.ok(el !== null);
  assert.equal(el.type, DockLayer);
});

test('buildDockItems with real installed apps: showAll false returns only chosen, showAll true includes divider and installed', () => {
  const installed = getInstalledApps();

  // 1. showAll false (Phase 2 default) -> only chosen apps
  const chosenOnly = buildDockItems(BLUEPRINT_DOCK.apps, installed, false);
  assert.equal(chosenOnly.length, BLUEPRINT_DOCK.apps.length);
  assert.ok(!chosenOnly.some(i => i.kind === 'divider'));

  // 2. showAll true -> chosen apps + divider + installed apps
  const allItems = buildDockItems(BLUEPRINT_DOCK.apps, installed, true);
  assert.ok(allItems.length >= BLUEPRINT_DOCK.apps.length + 1);
  for (let i = 0; i < BLUEPRINT_DOCK.apps.length; i++) {
    assert.equal(allItems[i].kind, 'pinned');
    assert.equal(allItems[i].id, BLUEPRINT_DOCK.apps[i].id);
  }
  assert.equal(allItems[BLUEPRINT_DOCK.apps.length].kind, 'divider');
  if (allItems.length > BLUEPRINT_DOCK.apps.length + 1) {
    assert.equal(allItems[BLUEPRINT_DOCK.apps.length + 1].kind, 'app');
  }
});
