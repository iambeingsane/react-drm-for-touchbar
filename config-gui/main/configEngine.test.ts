import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { readConfig, writeConfig, restartService } from './configEngine';
import type { Run } from './configEngine';
import type { JsonValue } from './configEngine';

const BLUEPRINT = path.join(__dirname, '..', '..', 'linux-touchbar-control-center', 'config.blueprint.ts');

function withFixture(run: (configPath: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-engine-test-'));
  const configPath = path.join(dir, 'config.ts');
  fs.copyFileSync(BLUEPRINT, configPath);
  try {
    run(configPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('true no-op read+write produces a byte-identical file', () => {
  withFixture(configPath => {
    const before = fs.readFileSync(configPath, 'utf8');
    const all = readConfig(configPath, BLUEPRINT);
    writeConfig(configPath, all);
    const after = fs.readFileSync(configPath, 'utf8');
    assert.equal(after, before);
  });
});

test('editing one DISPLAY field leaves siblings and comments untouched', () => {
  withFixture(configPath => {
    const before = readConfig(configPath, BLUEPRINT);
    const display = before.DISPLAY as Record<string, unknown>;
    writeConfig(configPath, { DISPLAY: { ...display, dimSecs: 999 } });
    const after = readConfig(configPath, BLUEPRINT);
    assert.equal((after.DISPLAY as Record<string, unknown>).dimSecs, 999);
    assert.equal((after.DISPLAY as Record<string, unknown>).offSecs, display.offSecs);
    const text = fs.readFileSync(configPath, 'utf8');
    assert.match(text, /partialFlush:\s*false,\s*\/\/ true = not ready yet/);
  });
});

test('SCREENSHOT.dir (a computed template literal) survives editing SCREENSHOT.keys', () => {
  withFixture(configPath => {
    const before = readConfig(configPath, BLUEPRINT);
    writeConfig(configPath, { SCREENSHOT: { keys: ['ctrl', 'alt', 'x'] } });
    const text = fs.readFileSync(configPath, 'utf8');
    assert.match(text, /dir:\s*`\$\{picturesDir\}\/touchbar`/);
    const after = readConfig(configPath, BLUEPRINT);
    assert.deepEqual((after.SCREENSHOT as Record<string, unknown>).keys, ['ctrl', 'alt', 'x']);
  });
});

test('keycode arrays round-trip through named KEY constants, not raw numbers', () => {
  withFixture(configPath => {
    writeConfig(configPath, { DEFAULT_BROWSER_KEYS: { reload: [56, 19] } }); // LEFTALT, KEY_R
    const text = fs.readFileSync(configPath, 'utf8');
    assert.match(text, /reload:\s*\[KEY\.LEFTALT, KEY\.KEY_R\]/);
    const after = readConfig(configPath, BLUEPRINT);
    assert.deepEqual((after.DEFAULT_BROWSER_KEYS as Record<string, unknown>).reload, [56, 19]);
  });
});

test('as const and as Type casts are preserved after editing', () => {
  withFixture(configPath => {
    const before = readConfig(configPath, BLUEPRINT);
    writeConfig(configPath, { FN_LAYER: { ...(before.FN_LAYER as object), longMs: 500 } });
    const text = fs.readFileSync(configPath, 'utf8');
    const mode = (before.FN_LAYER as Record<string, unknown>).mode as string;
    assert.match(text, new RegExp(`mode:\\s*'${mode}' as 'hold' \\| 'toggle' \\| 'double-tap'`));
    assert.match(text, /DISPLAY = \{[\s\S]*?\} as const;/); // untouched section keeps its cast
  });
});

test('DOCK.apps: existing app patched by id keeps unedited fields and formatting', () => {
  withFixture(configPath => {
    const before = readConfig(configPath, BLUEPRINT);
    const apps = (before.DOCK as Record<string, JsonValue>).apps as Record<string, JsonValue>[];
    writeConfig(configPath, {
      DOCK: { ...(before.DOCK as object), apps: [{ ...apps[0], iconGlyph: 'FaFolderOpen' }] },
    });
    const text = fs.readFileSync(configPath, 'utf8');
    assert.match(text, /id: 'files'/); // original quoting preserved — wasn't touched
    assert.match(text, /icon: FaFolderOpen/);
    assert.match(text, /\] as DockApp\[\]/); // array cast preserved
    const after = readConfig(configPath, BLUEPRINT);
    const afterApps = (after.DOCK as Record<string, JsonValue>).apps as Record<string, JsonValue>[];
    assert.equal(afterApps.length, 1);
    assert.equal(afterApps[0].iconGlyph, 'FaFolderOpen');
  });
});

test('DOCK.apps: adding a new icon adds the react-icons import, without duplicating existing ones', () => {
  withFixture(configPath => {
    const before = readConfig(configPath, BLUEPRINT);
    const apps = (before.DOCK as Record<string, JsonValue>).apps as Record<string, JsonValue>[];
    writeConfig(configPath, {
      DOCK: {
        ...(before.DOCK as object),
        apps: [...apps, { id: 'spotify', label: 'Spotify', iconGlyph: 'FaSpotify', color: '#1db954', command: 'spotify' }],
      },
    });
    const text = fs.readFileSync(configPath, 'utf8');
    const importLine = text.split('\n').find((l: string) => l.includes("from 'react-icons/fa6'"))!;
    assert.match(importLine, /FaSpotify/);
    assert.equal((importLine.match(/FaFolder\b/g) ?? []).length, 1); // not duplicated
  });
});

test('a field missing from config.ts (blueprint gained it later) falls back to the blueprint value', () => {
  withFixture(configPath => {
    // Simulate an older config.ts predating DOCK.shortcut.mode/doubleMs.
    const text = fs.readFileSync(configPath, 'utf8');
    const stripped = text.replace(
      /shortcut:\s*\{[\s\S]*?\},\n\};/,
      "shortcut: {\n    key: 'ralt' as KeyId,\n  },\n};",
    );
    assert.notEqual(stripped, text); // sanity: the replace actually matched something
    fs.writeFileSync(configPath, stripped);

    const config = readConfig(configPath, BLUEPRINT);
    const shortcut = (config.DOCK as Record<string, JsonValue>).shortcut as Record<string, JsonValue>;
    assert.equal(shortcut.key, 'ralt');    // present in config.ts — user's own value wins
    assert.equal(shortcut.mode, 'double-tap'); // missing from config.ts — blueprint's default fills in
    assert.equal(shortcut.doubleMs, 350);
  });
});

test('saving without touching a blueprint-filled-in field writes it into config.ts', () => {
  withFixture(configPath => {
    const text = fs.readFileSync(configPath, 'utf8');
    fs.writeFileSync(configPath, text.replace(
      /shortcut:\s*\{[\s\S]*?\},\n\};/,
      "shortcut: {\n    key: 'ralt' as KeyId,\n  },\n};",
    ));

    const config = readConfig(configPath, BLUEPRINT);
    writeConfig(configPath, { DOCK: config.DOCK as JsonValue });

    const after = readConfig(configPath, BLUEPRINT);
    const shortcut = (after.DOCK as Record<string, JsonValue>).shortcut as Record<string, JsonValue>;
    assert.equal(shortcut.mode, 'double-tap');
    const savedText = fs.readFileSync(configPath, 'utf8');
    // New properties are written via JSON.stringify (double quotes), unlike
    // the blueprint's own hand-written single-quote style — quote style isn't
    // what this test is checking, just that the field actually landed in the file.
    assert.match(savedText, /mode:\s*"double-tap"/); // materialized into the file, not just the in-memory snapshot
  });
});

test('a dist/config.js sync failure does not mask a successful config.ts save', () => {
  withFixture(configPath => {
    const distDir = path.join(path.dirname(configPath), 'dist');
    // Make the sync target unwritable (a directory where a file is expected)
    // so syncCompiledConfig is guaranteed to throw.
    fs.mkdirSync(path.join(distDir, 'config.js'), { recursive: true });

    assert.doesNotThrow(() => writeConfig(configPath, { DISPLAY: { dimSecs: 333 } }));

    const after = readConfig(configPath, BLUEPRINT);
    assert.equal((after.DISPLAY as Record<string, unknown>).dimSecs, 333);
  });
});

test('writeConfig does nothing to dist/ when no prior build exists', () => {
  withFixture(configPath => {
    writeConfig(configPath, { DISPLAY: { dimSecs: 111 } });
    const distDir = path.join(path.dirname(configPath), 'dist');
    assert.equal(fs.existsSync(distDir), false);
  });
});

test('writeConfig refreshes dist/config.js so production (node dist/index.js) sees the new value too', () => {
  withFixture(configPath => {
    const distDir = path.join(path.dirname(configPath), 'dist');
    fs.mkdirSync(distDir);
    fs.writeFileSync(path.join(distDir, 'config.js'), '"use strict";\nexports.DISPLAY = { dimSecs: 1 };\n');

    writeConfig(configPath, { DISPLAY: { dimSecs: 222 } });

    const compiledText = fs.readFileSync(path.join(distDir, 'config.js'), 'utf8');
    assert.match(compiledText, /dimSecs:\s*222/);
    assert.match(compiledText, /"use strict"/); // real CommonJS output, not a raw copy of config.ts
    assert.match(compiledText, /require\(["']react-drm["']\)/); // KEY import compiled, not left as ESM
  });
});

test('BAR_LAYOUT string-array round-trips and reorders survive', () => {
  withFixture(configPath => {
    const read = readConfig(configPath, BLUEPRINT);
    assert.deepEqual(read.BAR_LAYOUT, {
      rightButtons: ['back', 'volume', 'brightness', 'linux', 'playpause', 'screenshot', 'snake'],
      hidden: [],
    });
    writeConfig(configPath, {
      BAR_LAYOUT: { rightButtons: ['snake', 'back', 'screenshot', 'volume', 'brightness', 'linux', 'playpause'] },
    });
    const after = readConfig(configPath, BLUEPRINT);
    assert.deepEqual(after.BAR_LAYOUT, {
      rightButtons: ['snake', 'back', 'screenshot', 'volume', 'brightness', 'linux', 'playpause'],
      hidden: [],
    });
  });
});

test('BAR_LAYOUT reorder leaves every other config section byte-identical', () => {
  withFixture(configPath => {
    const before = fs.readFileSync(configPath, 'utf8');
    writeConfig(configPath, {
      BAR_LAYOUT: { rightButtons: ['volume', 'back', 'brightness', 'linux', 'playpause', 'screenshot', 'snake'] },
    });
    const after = fs.readFileSync(configPath, 'utf8');
    for (const section of ['export const DISPLAY', 'export const DOCK', 'export const FN_KEYS']) {
      const extract = (src: string): string => {
        const i = src.indexOf(section);
        return i === -1 ? '' : src.slice(i, i + 400);
      };
      assert.equal(extract(after), extract(before), `${section} must be untouched`);
    }
    assert.match(after, /rightButtons: \["volume", "back",/);
  });
});

test('BAR_LAYOUT.hidden keeps its `as string[]` cast when written', () => {
  withFixture(configPath => {
    writeConfig(configPath, { BAR_LAYOUT: { hidden: ['volume', 'vscode.run'] } });
    const text = fs.readFileSync(configPath, 'utf8');
    assert.match(text, /hidden: \["volume", "vscode\.run"\] as string\[\]/);
    assert.deepEqual((readConfig(configPath, BLUEPRINT).BAR_LAYOUT as { hidden: string[] }).hidden, ['volume', 'vscode.run']);
  });
});

test('LEFT_LAYOUT reorders a group and gains a new page, including under `as const`', () => {
  withFixture(configPath => {
    // The machine-local config.ts declares LEFT_LAYOUT `as const`; mirror that.
    const src = fs.readFileSync(configPath, 'utf8')
      .replace(/(export const LEFT_LAYOUT = \{[\s\S]*?\n\})(;)/, '$1 as const$2');
    fs.writeFileSync(configPath, src);
    writeConfig(configPath, {
      LEFT_LAYOUT: {
        vscode: { run: ['stop', 'run', 'stepOver', 'stepInto', 'stepOut'] },
        browser: { tabs: ['closeTab', 'newTab'] },
      },
    });
    const text = fs.readFileSync(configPath, 'utf8');
    assert.match(text, /\} as const;/);
    const left = readConfig(configPath, BLUEPRINT).LEFT_LAYOUT as Record<string, Record<string, string[]>>;
    assert.deepEqual(left.vscode.run, ['stop', 'run', 'stepOver', 'stepInto', 'stepOut']);
    assert.deepEqual(left.browser, { tabs: ['closeTab', 'newTab'] });
    assert.ok(left.vscode.edit.length > 0, 'untouched groups survive');
  });
});

// ---------------------------------------------------------------------------
// restartService — the Apply path. Never touches a real systemd: every case
// injects a fake runner, so no test can restart the bar.
// ---------------------------------------------------------------------------

/** Builds a fake runner from a map of command -> exit code. */
function fakeRun(codes: Record<string, number>): { run: Run; calls: string[] } {
  const calls: string[] = [];
  const run: Run = async cmd => {
    calls.push(cmd);
    const code = codes[cmd] ?? 0;
    return { code, stdout: '', stderr: code === 0 ? '' : `denied: ${cmd}` };
  };
  return { run, calls };
}

const SYSTEM_EXISTS = 'systemctl cat react-drm.service';
const SYSTEM_RESTART = 'systemctl restart react-drm.service';
const SYSTEM_RESTART_SUDO = 'sudo -n systemctl restart react-drm.service';
const USER_EXISTS = 'systemctl --user cat react-drm.service';
const USER_RESTART = 'systemctl --user restart react-drm.service';

test('restartService: system unit + polkit succeeds with a bare systemctl', async () => {
  const { run, calls } = fakeRun({ [SYSTEM_EXISTS]: 0, [SYSTEM_RESTART]: 0 });
  const r = await restartService(run);
  assert.equal(r.ok, true);
  assert.match(r.message, /system unit/);
  // sudo must not be attempted when polkit already worked.
  assert.ok(!calls.includes(SYSTEM_RESTART_SUDO), 'did not fall through to sudo');
});

test('restartService: system unit, polkit denied, sudo succeeds', async () => {
  const { run } = fakeRun({ [SYSTEM_EXISTS]: 0, [SYSTEM_RESTART]: 1, [SYSTEM_RESTART_SUDO]: 0 });
  const r = await restartService(run);
  assert.equal(r.ok, true);
  assert.match(r.message, /via sudo/);
});

test('restartService: system unit, both denied — says so instead of blaming the user unit', async () => {
  const { run, calls } = fakeRun({ [SYSTEM_EXISTS]: 0, [SYSTEM_RESTART]: 1, [SYSTEM_RESTART_SUDO]: 1 });
  const r = await restartService(run);
  assert.equal(r.ok, false);
  // The old code fell through to `systemctl --user` and returned
  // "Failed to restart react-drm.service: Unit react-drm.service not found.",
  // which is false — the system unit exists and exists right there.
  assert.doesNotMatch(r.message, /Unit react-drm\.service not found/);
  assert.match(r.message, /system service/);
  assert.match(r.message, /install-recovery\.sh/);
  assert.match(r.message, /sudo systemctl restart react-drm/);
  // and it must not have tried the user unit at all
  assert.ok(!calls.includes(USER_RESTART), 'did not fall through to a non-existent user unit');
});

test('restartService: user unit when there is no system unit', async () => {
  const { run } = fakeRun({ [SYSTEM_EXISTS]: 1, [USER_EXISTS]: 0, [USER_RESTART]: 0 });
  const r = await restartService(run);
  assert.equal(r.ok, true);
  assert.match(r.message, /user unit/);
});

test('restartService: user unit exists but the restart fails — reports that unit', async () => {
  const { run } = fakeRun({ [SYSTEM_EXISTS]: 1, [USER_EXISTS]: 0, [USER_RESTART]: 1 });
  const r = await restartService(run);
  assert.equal(r.ok, false);
  assert.match(r.message, /user service/);
});

test('restartService: neither unit exists', async () => {
  const { run } = fakeRun({ [SYSTEM_EXISTS]: 1, [USER_EXISTS]: 1 });
  const r = await restartService(run);
  assert.equal(r.ok, false);
  assert.match(r.message, /no react-drm service found/);
});

test('restartService: every command gets a timeout', async () => {
  const timeouts: number[] = [];
  const run: Run = async (_cmd, timeoutMs) => { timeouts.push(timeoutMs); return { code: 1, stdout: '', stderr: '' }; };
  await restartService(run);
  assert.ok(timeouts.length > 0, 'ran at least one command');
  assert.ok(timeouts.every(t => t > 0), `every command has a timeout, got ${JSON.stringify(timeouts)}`);
});
