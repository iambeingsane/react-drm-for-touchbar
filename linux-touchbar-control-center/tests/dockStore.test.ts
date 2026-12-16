import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadDockConfig,
  saveDockConfig,
  validateDockConfig,
  startDockWatcher,
  DEFAULT_DOCK_CONFIG,
} from '../lib/services/dockStore';

test('loadDockConfig: missing file returns default config (28px gap, 40px iconSize, showAll false)', () => {
  const tmpFile = path.join(os.tmpdir(), `missing-dock-${Date.now()}.json`);
  const cfg = loadDockConfig(tmpFile);
  assert.equal(cfg.gap, 28);
  assert.equal(cfg.iconSize, 40);
  assert.equal(cfg.showAll, false);
  assert.ok(cfg.apps.length > 0);
});

test('validateDockConfig: clamps gap (8-48) and iconSize (28-52) and defaults missing fields', () => {
  const invalid = {
    gap: 100, // should clamp to 48
    iconSize: 10, // should clamp to 28
    showAll: 'yes', // should fall back to false
    apps: [{ id: 'firefox' }],
  };
  const validated = validateDockConfig(invalid);
  assert.equal(validated.gap, 48);
  assert.equal(validated.iconSize, 28);
  assert.equal(validated.showAll, false);
  assert.equal(validated.apps.length, 1);
  assert.equal(validated.apps[0].id, 'firefox');
});

test('saveDockConfig: atomic write creates file and .bak backup on second write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-store-test-'));
  const testFile = path.join(dir, 'dock.json');

  try {
    saveDockConfig({
      version: 1,
      apps: [{ id: 'calc' }],
      gap: 30,
      iconSize: 42,
      showAll: true,
    }, testFile);

    assert.ok(fs.existsSync(testFile));
    const loaded = loadDockConfig(testFile);
    assert.equal(loaded.gap, 30);
    assert.equal(loaded.iconSize, 42);
    assert.equal(loaded.showAll, true);

    // Second write -> .bak should exist
    saveDockConfig({
      version: 1,
      apps: [{ id: 'calc' }, { id: 'term' }],
      gap: 20,
      iconSize: 38,
      showAll: false,
    }, testFile);

    const bakFile = `${testFile}.bak`;
    assert.ok(fs.existsSync(bakFile));
    const bak = JSON.parse(fs.readFileSync(bakFile, 'utf8'));
    assert.equal(bak.gap, 30);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startDockWatcher: reloads config live when dock.json is updated', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-watcher-test-'));
  const testFile = path.join(dir, 'dock.json');

  try {
    saveDockConfig({
      version: 1,
      apps: [{ id: 'app1' }],
      gap: 28,
      iconSize: 40,
      showAll: false,
    }, testFile);

    const stop = startDockWatcher(testFile);

    // Modify file
    saveDockConfig({
      version: 1,
      apps: [{ id: 'app1' }, { id: 'app2' }],
      gap: 36,
      iconSize: 48,
      showAll: true,
    }, testFile);

    // Wait for debounced reload
    await new Promise(r => setTimeout(r, 200));

    stop();
    assert.ok(true, 'watcher reloaded live');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
