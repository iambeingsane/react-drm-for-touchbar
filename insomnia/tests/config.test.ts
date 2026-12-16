import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, DEFAULT_CONFIG } from '../src/config';

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-config-'));
  return { dir, file: path.join(dir, 'insomnia', 'config.json') };
}

test('a missing config file is created with the documented defaults', () => {
  const { file } = tmp();
  const logs: string[] = [];
  const cfg = loadConfig(file, m => logs.push(m));
  assert.deepEqual(cfg, DEFAULT_CONFIG);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), DEFAULT_CONFIG, 'defaults written to disk');
  assert.match(logs.join('\n'), /created default config/);
});

test('a valid config is returned as parsed, missing sections defaulted', () => {
  const { file } = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const custom = { lidClosed: { displayOff: false, keyboardLightOff: true, mute: false, freezeApps: ['vlc'] } };
  fs.writeFileSync(file, JSON.stringify(custom));
  assert.deepEqual(loadConfig(file), { ...custom, safety: DEFAULT_CONFIG.safety, lid: DEFAULT_CONFIG.lid });
});

test('invalid JSON logs and uses defaults without touching the file', () => {
  const { file } = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ this is not json');
  const logs: string[] = [];
  const cfg = loadConfig(file, m => logs.push(m));
  assert.deepEqual(cfg, DEFAULT_CONFIG);
  assert.match(logs.join('\n'), /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ this is not json', 'file not clobbered');
});

test('field-level garbage falls back per field, names are normalized', () => {
  const { file } = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    lidClosed: { displayOff: 'yes', mute: false, freezeApps: ['Slack', '', 42, '  DISCORD  '] },
  }));
  const logs: string[] = [];
  const cfg = loadConfig(file, m => logs.push(m));
  assert.deepEqual(cfg, {
    lidClosed: {
      displayOff: true, // fell back to default (was a string)
      keyboardLightOff: true,
      mute: false,
      freezeApps: ['slack', 'discord'], // trimmed, lowercased, non-strings dropped
    },
    safety: { lowPowerBelow: 40, endBelow: 10, hotC: 90, criticalC: 97 },
    lid: DEFAULT_CONFIG.lid,
  });
});

test('the created default config carries the documented safety thresholds', () => {
  const { file } = tmp();
  const cfg = loadConfig(file);
  assert.deepEqual(cfg.safety, { lowPowerBelow: 40, endBelow: 10, hotC: 90, criticalC: 97 });
});

test('safety fields fall back per field, too', () => {
  const { file } = tmp();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ safety: { lowPowerBelow: 'x', hotC: 85 } }));
  const cfg = loadConfig(file);
  assert.deepEqual(cfg.safety, { lowPowerBelow: 40, endBelow: 10, hotC: 85, criticalC: 97 });
});
