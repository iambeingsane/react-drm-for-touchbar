import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getInstalledApps } from '../lib/services/apps';

test('getInstalledApps: returns apps deduplicated by desktop id and by (name, command)', () => {
  const apps = getInstalledApps();
  const seenIds = new Set<string>();
  const seenNameCmd = new Set<string>();

  for (const app of apps) {
    // 1. No duplicate desktop IDs
    assert.equal(seenIds.has(app.id), false, `duplicate desktop id: ${app.id}`);
    seenIds.add(app.id);

    // 2. No duplicate (name, command)
    const key = `${app.name.toLowerCase()}::${app.command.toLowerCase()}`;
    assert.equal(seenNameCmd.has(key), false, `duplicate (name, command): ${key}`);
    seenNameCmd.add(key);
  }
});
