import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Journal } from '../src/journal';

function tmpJournal() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insomnia-journal-'));
  return { dir, file: path.join(dir, 'journal.json'), journal: new Journal(path.join(dir, 'journal.json')) };
}

test('readAll on a missing file is an empty array', () => {
  const { journal } = tmpJournal();
  assert.deepEqual(journal.readAll(), []);
});

test('append writes valid JSON and readAll round-trips entries in order', () => {
  const { file, journal } = tmpJournal();
  journal.append({ kind: 'session', startedAt: 1 });
  journal.append({ kind: 'kbd', value: 2 });
  assert.deepEqual(journal.readAll(), [
    { kind: 'session', startedAt: 1 },
    { kind: 'kbd', value: 2 },
  ]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), journal.readAll());
});

test('remove drops matching entries and keeps the rest', () => {
  const { journal } = tmpJournal();
  journal.append({ kind: 'session', startedAt: 1 });
  journal.append({ kind: 'kbd', value: 2 });
  journal.remove(e => e.kind === 'session');
  assert.deepEqual(journal.readAll(), [{ kind: 'kbd', value: 2 }]);
});

test('atomic write: a crash between write and rename leaves the old journal intact and the temp ignored', () => {
  const { journal } = tmpJournal();
  journal.append({ kind: 'session', startedAt: 1 });

  const realRename = fs.renameSync;
  fs.renameSync = () => {
    throw new Error('simulated crash between write and rename');
  };
  let threw = false;
  try {
    journal.append({ kind: 'session', startedAt: 2 });
  } catch {
    threw = true;
  } finally {
    fs.renameSync = realRename;
  }
  assert.equal(threw, true, 'append should surface the failed rename');

  // The old journal is untouched, and the abandoned .tmp file is ignored by reads.
  assert.deepEqual(journal.readAll(), [{ kind: 'session', startedAt: 1 }]);

  // The next append recovers: it overwrites the stale temp and succeeds.
  journal.append({ kind: 'session', startedAt: 3 });
  assert.deepEqual(journal.readAll(), [
    { kind: 'session', startedAt: 1 },
    { kind: 'session', startedAt: 3 },
  ]);
});
