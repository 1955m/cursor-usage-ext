import initSqlJs from 'sql.js';
import { migrate } from './migrations.js';

let sqlPromise = null;

// Load the sql.js WASM once. `wasmBinary` is given by the extension (bundled file);
// in Node (unit tests) sql.js finds its own wasm file.
export function loadSql(wasmBinary) {
  if (!sqlPromise) sqlPromise = initSqlJs(wasmBinary ? { wasmBinary } : undefined);
  return sqlPromise;
}

// Thin wrapper over a sql.js Database: plain objects in, plain objects out.
export class Db {
  constructor(SQL, bytes) {
    this.raw = bytes ? new SQL.Database(bytes) : new SQL.Database();
  }

  exec(sql) {
    this.raw.exec(sql);
  }

  run(sql, params = []) {
    this.raw.run(sql, params);
    return this.raw.getRowsModified();
  }

  all(sql, params = []) {
    const stmt = this.raw.prepare(sql);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  get(sql, params = []) {
    return this.all(sql, params)[0];
  }

  // Run `fn` inside a transaction; rolls back and rethrows on error.
  tx(fn) {
    this.raw.exec('BEGIN');
    try {
      const result = fn();
      this.raw.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK');
      } catch {
        // the transaction may already be gone
      }
      throw err;
    }
  }

  export() {
    return this.raw.export();
  }

  close() {
    this.raw.close();
  }
}

const SQLITE_MAGIC = 'SQLite format 3\0';

export function looksLikeSqlite(bytes) {
  if (!bytes || bytes.length < 512) return false;
  for (let i = 0; i < SQLITE_MAGIC.length; i += 1) {
    if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

// Open the newest healthy database from `store` (store.loadAll() lists candidates,
// newest first); fall back to older copies, then to a fresh database.
// Returns { db, source: 'store' | 'fresh', skipped: number }.
export async function openDatabase(store, SQL, { readOnly = false } = {}) {
  const candidates = await store.loadAll();
  let skipped = 0;
  for (const bytes of candidates) {
    if (!looksLikeSqlite(bytes)) {
      skipped += 1;
      continue;
    }
    let db;
    try {
      db = new Db(SQL, bytes);
      const check = db.get('PRAGMA quick_check');
      if (!check || check.quick_check !== 'ok') throw new Error('quick_check failed');
      if (!readOnly) migrate(db);
      if (readOnly) db.exec('PRAGMA query_only = ON');
      return { db, source: 'store', skipped };
    } catch {
      skipped += 1;
      if (db) db.close();
    }
  }
  const db = new Db(SQL);
  if (!readOnly) migrate(db);
  return { db, source: 'fresh', skipped };
}
