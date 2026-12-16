import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { diffConfigKeys, startConfigHotReload } from '../lib/services/configHotReload';
import { getLayout } from '../lib/utils/layoutStore';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function tempConfig(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-hot-'));
  const file = path.join(dir, 'config.js');
  return { dir, file };
}

// Plain CommonJS data module — the real config.ts has the same shape (consts
// exported from a module), and require() of a .js file needs no loader.
function writeConfig(file: string, body: Record<string, unknown>): void {
  fs.writeFileSync(file, 'module.exports = ' + JSON.stringify(body) + ';\n');
}

test('diffConfigKeys: layout-only change', () => {
  const prev = { BAR_LAYOUT: { rightButtons: ['back'] }, SLEEP: { enabled: true } };
  const next = { BAR_LAYOUT: { rightButtons: ['volume', 'back'] }, SLEEP: { enabled: true } };
  const d = diffConfigKeys(prev, next);
  assert.equal(d.layoutChanged, true);
  assert.deepEqual(d.otherChanged, []);
});

test('diffConfigKeys: non-layout change names the key', () => {
  const prev = { BAR_LAYOUT: { rightButtons: ['back'] }, SLEEP: { enabled: true } };
  const next = { BAR_LAYOUT: { rightButtons: ['back'] }, SLEEP: { enabled: false } };
  const d = diffConfigKeys(prev, next);
  assert.equal(d.layoutChanged, false);
  assert.deepEqual(d.otherChanged, ['SLEEP']);
});

test('diffConfigKeys: both kinds at once, and added/removed keys count as changes', () => {
  const prev = { BAR_LAYOUT: { rightButtons: ['back'] } };
  const next = { BAR_LAYOUT: { rightButtons: ['back'] }, DOCK: { apps: ['files'] }, ESC_KEY: 1 };
  const d = diffConfigKeys(prev, next);
  assert.equal(d.layoutChanged, false);
  assert.deepEqual(d.otherChanged.sort(), ['DOCK', 'ESC_KEY']);
});

test('watcher: a config edit reaches the live layout without a restart', async () => {
  const { file } = tempConfig();
  writeConfig(file, { BAR_LAYOUT: { rightButtons: ['back', 'volume'] } });
  const before = getLayout().rightButtons;

  const seen: Array<{ applied: boolean; layoutChanged: boolean; otherChanged: string[] }> = [];
  const w = startConfigHotReload({
    configPath: file,
    debounceMs: 30,
    onChange: info => seen.push(info),
  });
  try {
    // Baseline == what the store already had; no change event yet.
    await sleep(120);
    assert.deepEqual(seen, []);

    writeConfig(file, { BAR_LAYOUT: { rightButtons: ['volume', 'back'] } });
    await sleep(400);
    assert.deepEqual(getLayout().rightButtons, ['volume', 'back'], 'layout updated live');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].applied, true);
    assert.equal(seen[0].layoutChanged, true);
    assert.notDeepEqual(before, getLayout().rightButtons);
  } finally {
    w.stop();
  }
});

test('watcher: non-layout changes are reported, not applied, and do not touch the layout', async () => {
  const { file } = tempConfig();
  writeConfig(file, { BAR_LAYOUT: { rightButtons: ['back'] }, SLEEP: { enabled: true } });
  const layoutBefore = JSON.stringify(getLayout());

  const seen: Array<{ applied: boolean; otherChanged: string[] }> = [];
  const w = startConfigHotReload({ configPath: file, debounceMs: 30, onChange: i => seen.push(i) });
  try {
    writeConfig(file, { BAR_LAYOUT: { rightButtons: ['back'] }, SLEEP: { enabled: false } });
    await sleep(400);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].applied, false);
    assert.deepEqual(seen[0].otherChanged, ['SLEEP']);
    assert.equal(JSON.stringify(getLayout()), layoutBefore, 'layout untouched');
  } finally {
    w.stop();
  }
});

test('watcher: survives a broken config and picks up the next good one', async () => {
  const { file } = tempConfig();
  writeConfig(file, { BAR_LAYOUT: { rightButtons: ['back'] } });
  const w = startConfigHotReload({ configPath: file, debounceMs: 30, onChange: () => {} });
  try {
    // The initial file is the baseline, not a change — the store keeps whatever
    // it was seeded with until the file actually differs from it.
    const layoutBefore = JSON.stringify(getLayout());
    fs.writeFileSync(file, 'module.exports = { BAR_LAYOUT: ');   // syntax error
    await sleep(400);
    assert.equal(JSON.stringify(getLayout()), layoutBefore, 'bad config left the layout alone');

    writeConfig(file, { BAR_LAYOUT: { rightButtons: ['volume'] } });
    await sleep(400);
    assert.deepEqual(getLayout().rightButtons, ['volume'], 'recovers on the next good config');
  } finally {
    w.stop();
  }
});

test('watcher: a live lease stays intact — reset restores the NEW config, not the startup one', async () => {
  const { file } = tempConfig();
  writeConfig(file, { BAR_LAYOUT: { rightButtons: ['back'] } });
  const { applyConfigLayout, getSavedLayout } = await import('../lib/utils/layoutStore');

  const w = startConfigHotReload({ configPath: file, debounceMs: 30, onChange: () => {} });
  try {
    // What the live-layout socket does when an editor takes the lease:
    writeConfig(file, { BAR_LAYOUT: { rightButtons: ['volume'] } });
    await sleep(400);
    // editor pushes an unapplied edit:
    const { setLayout, parseLayoutPatchForTest } = await import('../lib/utils/layoutStore');
    void parseLayoutPatchForTest;
    setLayout({ rightButtons: ['volume', 'back'] });

    // The saved baseline must now be the NEW config, not the startup one.
    assert.deepEqual(getSavedLayout().rightButtons, ['volume']);
    assert.deepEqual(applyConfigLayout(getSavedLayout()).rightButtons, ['volume'],
      'reset restores the fresh config');
  } finally {
    w.stop();
  }
});
