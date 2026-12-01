import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Store {
  readonly db: DatabaseSync;
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA secure_delete = ON; CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, body TEXT NOT NULL)');
  }

  get<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT body FROM records WHERE key = ?').get(key);
    return row ? JSON.parse(String(row.body)) : undefined;
  }

  put(key: string, value: unknown) {
    this.db.prepare('INSERT INTO records VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET body = excluded.body')
      .run(key, JSON.stringify(value));
  }

  list<T>(prefix: string): T[] {
    return this.db.prepare('SELECT body FROM records WHERE key LIKE ? ORDER BY rowid DESC')
      .all(prefix + ':%').map(row => JSON.parse(String(row.body)));
  }

  remove(key: string) {
    this.db.prepare('DELETE FROM records WHERE key = ?').run(key);
  }

  clear() {
    this.db.exec('DELETE FROM records; VACUUM');
  }
}
