import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readDockData, writeDockData, toServedIconUrl } from './dock.ts';

test('toServedIconUrl formats local paths and preserves URLs', () => {
  assert.equal(toServedIconUrl(null), null);
  assert.equal(toServedIconUrl('/usr/share/icons/app.svg'), '/api/dock/icon?path=%2Fusr%2Fshare%2Ficons%2Fapp.svg');
  assert.equal(toServedIconUrl('data:image/svg+xml;base64,abc'), 'data:image/svg+xml;base64,abc');
  assert.equal(toServedIconUrl('https://example.com/icon.png'), 'https://example.com/icon.png');
});

test('readDockData with missing file returns default apps, gap 28, iconSize 40, showAll false', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbc-dock-test-'));
  const testDockJson = path.join(dir, 'dock.json');

  try {
    const data = await readDockData(testDockJson);
    assert.equal(data.gap, 28);
    assert.equal(data.iconSize, 40);
    assert.equal(data.showAll, false);
    assert.ok(data.chosen.length > 0);
    assert.ok(Array.isArray(data.installed));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('writeDockData writes atomically and creates a .bak backup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbc-dock-test-'));
  const testDockJson = path.join(dir, 'dock.json');

  try {
    // Initial write
    await writeDockData({
      apps: [{ id: 'firefox', name: 'Firefox', command: 'firefox' }],
      gap: 32,
      iconSize: 44,
      showAll: true,
    }, testDockJson);

    assert.ok(fs.existsSync(testDockJson));
    const firstContent = JSON.parse(fs.readFileSync(testDockJson, 'utf8'));
    assert.equal(firstContent.gap, 32);
    assert.equal(firstContent.iconSize, 44);
    assert.equal(firstContent.showAll, true);
    assert.equal(firstContent.apps[0].id, 'firefox');

    // Second write should create .bak containing first write
    await writeDockData({
      apps: [{ id: 'terminal', name: 'Terminal', command: 'ghostty' }],
      gap: 24,
      iconSize: 36,
      showAll: false,
    }, testDockJson);

    const bakPath = `${testDockJson}.bak`;
    assert.ok(fs.existsSync(bakPath), '.bak backup file created');
    const bakContent = JSON.parse(fs.readFileSync(bakPath, 'utf8'));
    assert.equal(bakContent.gap, 32, 'backup preserved previous state');

    const updated = await readDockData(testDockJson);
    assert.equal(updated.gap, 24);
    assert.equal(updated.iconSize, 36);
    assert.equal(updated.showAll, false);
    assert.equal(updated.chosen[0].id, 'terminal');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readDockData resolves real icons for Terminal and GitHub (not null or letter tile)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tbc-dock-icons-test-'));
  const testDockJson = path.join(dir, 'dock.json');

  try {
    await writeDockData({
      apps: [
        { id: 'terminal', name: 'Terminal', command: 'ghostty' },
        { id: 'github', name: 'GitHub', command: 'xdg-open', args: ['https://github.com'] },
      ],
      gap: 28,
      iconSize: 40,
      showAll: false,
    }, testDockJson);

    const data = await readDockData(testDockJson);
    assert.equal(data.chosen.length, 2);

    const termApp = data.chosen.find(a => a.id === 'terminal');
    assert.ok(termApp);
    assert.ok(termApp.iconSrc !== null, 'terminal must have a non-null iconSrc');
    assert.ok(termApp.iconSrc.startsWith('/api/dock/icon?path=') || termApp.iconSrc.startsWith('data:'));

    const ghApp = data.chosen.find(a => a.id === 'github');
    assert.ok(ghApp);
    assert.ok(ghApp.iconSrc !== null, 'github must have a non-null iconSrc');
    assert.ok(ghApp.iconSrc.startsWith('data:image/svg+xml'), 'github resolves to SVG data URL');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
