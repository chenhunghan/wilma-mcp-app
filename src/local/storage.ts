/** What the Durable Objects keep, in one SQLite file that only one process uses. */
import type { DatabaseSync } from "node:sqlite";
import { deserialize, serialize } from "node:v8";

/** Not imported at the top: older Node versions don't have it, and some that do print a warning when it loads. */
function sqlite(): typeof import("node:sqlite") {
  const warn = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    const found = process.getBuiltinModule?.("node:sqlite");
    if (found) return found;
  } finally {
    process.emitWarning = warn;
  }
  throw new Error(`It needs Node.js 22.13 or newer, and this is ${process.version}. Get the newest from https://nodejs.org.`);
}

/** Whether the file isn't a database any more, so nothing in it can be read. */
export const isBroken = (err: unknown): boolean => [11, 26].includes(((err as { errcode?: number }).errcode ?? 0) & 0xff);

/**
 * Held by the one process that may use or delete the data, until it ends,
 * however it ends; null while another has it. The file is always empty and is
 * never deleted. The data's own file can't do this: a broken one can't be
 * locked, and in its place may already be the new one of another process.
 */
export function lock(file: string): { release(): void } | null {
  const db = new (sqlite().DatabaseSync)(file);
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch (err) {
    db.close();
    if (/locked|busy/i.test(String(err))) return null;
    throw err;
  }
  return { release: () => db.close() };
}

export class Store {
  private db: DatabaseSync;

  /** Only for the process that has the lock. */
  constructor(file: string) {
    this.db = new (sqlite().DatabaseSync)(file);
    try {
      // A deleted login must be gone from the files too: SQLite leaves old rows in free pages and in its journal
      this.db.exec("PRAGMA locking_mode = EXCLUSIVE; PRAGMA secure_delete = ON; PRAGMA journal_mode = TRUNCATE; BEGIN EXCLUSIVE; COMMIT");
      this.db.exec("CREATE TABLE IF NOT EXISTS kv (object TEXT, key TEXT, value BLOB NOT NULL, PRIMARY KEY (object, key)) WITHOUT ROWID");
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  get(object: string, key: string): unknown {
    const row = this.db.prepare("SELECT value FROM kv WHERE object = ? AND key = ?").get(object, key);
    return row && deserialize(row["value"] as Uint8Array);
  }
  put(object: string, key: string, value: unknown): void {
    this.db.prepare("INSERT OR REPLACE INTO kv VALUES (?, ?, ?)").run(object, key, serialize(value));
  }
  delete(object: string, key: string): boolean {
    return this.db.prepare("DELETE FROM kv WHERE object = ? AND key = ?").run(object, key).changes > 0;
  }
  list(object: string, prefix: string): Map<string, unknown> {
    const rows = this.db.prepare("SELECT key, value FROM kv WHERE object = ? AND substr(key, 1, length(?)) = ? ORDER BY key").all(object, prefix, prefix);
    return new Map(rows.map((r) => [r["key"] as string, deserialize(r["value"] as Uint8Array)]));
  }

  /** Forgets everything. The file stays, so no other process can slip in with the old data. */
  clear(): void {
    this.db.exec("DELETE FROM kv");
  }
  close(): void {
    this.db.close();
  }
}
