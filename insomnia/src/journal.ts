// Undo journal: what the daemon changed and must restore. Recovery = replay.
// Written BEFORE any side effect, cleaned AFTER the undo. Atomic writes only —
// write a temp file next to the real one, then rename over it, so a crash
// between the two leaves the previous journal intact.

import fs from 'fs';
import os from 'os';
import path from 'path';

export interface JournalEntry {
  kind: string;
  [key: string]: unknown;
}

export class Journal {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  static defaultPath(): string {
    const stateHome = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
    return path.join(stateHome, 'insomnia', 'journal.json');
  }

  readAll(): JournalEntry[] {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (e: any) {
      if (e && e.code === 'ENOENT') return [];
      throw e;
    }
    return JSON.parse(raw);
  }

  append(entry: JournalEntry): void {
    const all = this.readAll();
    all.push(entry);
    this.atomicWrite(all);
  }

  remove(pred: (entry: JournalEntry) => boolean): void {
    const all = this.readAll();
    const kept = all.filter(e => !pred(e));
    if (kept.length === all.length) return;
    this.atomicWrite(kept);
  }

  private atomicWrite(entries: JournalEntry[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
  }
}
