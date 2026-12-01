import { describe, expect, it } from 'vitest';
import { freshDb } from './helpers.js';
import { parseMigrations, migrate, schemaVersion } from '../../src/db/migrations.js';
import { Db, openDatabase } from '../../src/db/sqlite.js';
import { memoryStore } from '../../src/db/stores.js';
import { addExtra, addLimitsHistory, addPlanHistory, getMeta, insertEvents, setMeta, syncEventWindow } from '../../src/db/repo.js';

const event = (key, ts, cents = 10) => ({
  key, ts, model: 'm', kind: 'k', chargedCents: cents, tokenFeeCents: 0, tokenCostCents: cents, requestCost: 1,
  inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: null, isChargeable: 1, isHeadless: 0, isTokenBased: 1,
  isCloudAgent: 0, isServiceAccount: 0, costLabel: '$0.10', convoHash: 'abc',
});

describe('schema and migrations', () => {
  it('schema.sql has numbered migrations starting at 1', () => {
    const m = parseMigrations();
    expect(m[0]).toMatchObject({ version: 1, name: 'initial schema' });
    expect(m.map((x) => x.version)).toEqual(m.map((_, i) => i + 1));
  });

  it('applies once and is idempotent', async () => {
    const { db } = await freshDb();
    expect(schemaVersion(db)).toBe(2);
    expect(migrate(db)).toEqual([]);
    const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    for (const t of ['migrations', 'meta', 'snapshots', 'fetch_log', 'events', 'model_aggregates', 'cycles', 'plan_history', 'limits_history', 'daily_analytics', 'extras']) {
      expect(tables).toContain(t);
    }
  });

  it('rejects a gap in migration numbers', () => {
    expect(() => parseMigrations('-- migration 1: a\nSELECT 1;\n-- migration 3: b\nSELECT 2;')).toThrow(/must be 1\.\.n/);
  });

  it('a failing migration rolls back and is not recorded', async () => {
    const { db } = await freshDb();
    expect(() => migrate(db, [...parseMigrations(), { version: 3, name: 'bad', sql: 'CREATE TABLE ok_t (a); CREATE TABLE ok_t (a);' }])).toThrow();
    expect(schemaVersion(db)).toBe(2);
    expect(db.all("SELECT name FROM sqlite_master WHERE name = 'ok_t'")).toHaveLength(0);
  });
});

describe('repo writes', () => {
  it('events: same key twice is stored once', async () => {
    const { db } = await freshDb();
    expect(insertEvents(db, [event('a', 1), event('b', 2)])).toBe(2);
    expect(insertEvents(db, [event('a', 1), event('c', 3)])).toBe(1);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(3);
  });

  it('syncEventWindow mirrors a fetched window and never deletes on an empty answer', async () => {
    const { db } = await freshDb();
    insertEvents(db, [event('a', 10, 5), event('b', 20, 5), event('old', 1, 5)]);
    syncEventWindow(db, [event('b2', 20, 7)], 10, 30); // 'a' and 'b' were revised away; 'old' is outside the window
    expect(db.all('SELECT key FROM events ORDER BY ts').map((r) => r.key)).toEqual(['old', 'b2']);
    syncEventWindow(db, [], 0, 100);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(2);
  });

  it('history tables only grow when something changed', async () => {
    const { db } = await freshDb();
    expect(addPlanHistory(db, { planName: 'Team', extra: { a: 1 } }, 1)).toBe(1);
    expect(addPlanHistory(db, { planName: 'Team', extra: { a: 1 } }, 2)).toBe(0);
    expect(addPlanHistory(db, { planName: 'Pro', extra: { a: 1 } }, 3)).toBe(1);
    expect(addLimitsHistory(db, { hardLimitCents: 1 }, 1)).toBe(1);
    expect(addLimitsHistory(db, { hardLimitCents: 1 }, 2)).toBe(0);
    expect(addExtra(db, 'k', { b: 2, a: 1 }, 1)).toBe(1);
    expect(addExtra(db, 'k', { a: 1, b: 2 }, 2)).toBe(0); // key order does not matter
  });

  it('meta set/get', async () => {
    const { db } = await freshDb();
    setMeta(db, 'x', 5);
    setMeta(db, 'x', 6);
    expect(getMeta(db, 'x')).toBe('6');
    expect(getMeta(db, 'nope')).toBeNull();
  });
});

describe('persistence', () => {
  it('round-trips through a store', async () => {
    const { SQL, db } = await freshDb();
    insertEvents(db, [event('a', 1)]);
    const store = memoryStore();
    await store.save(db.export());
    const { db: reopened, source } = await openDatabase(store, SQL);
    expect(source).toBe('store');
    expect(reopened.get('SELECT COUNT(*) AS n FROM events').n).toBe(1);
  });

  it('a damaged newest copy falls back to the previous one', async () => {
    const { SQL, db } = await freshDb();
    insertEvents(db, [event('a', 1)]);
    const store = memoryStore();
    await store.save(db.export());
    insertEvents(db, [event('b', 2)]);
    const damaged = db.export();
    damaged.fill(0, 0, 16); // a killed write that left the header unreadable
    await store.save(damaged);
    const { db: reopened, source, skipped } = await openDatabase(store, SQL);
    expect(source).toBe('store');
    expect(skipped).toBe(1);
    expect(reopened.get('SELECT COUNT(*) AS n FROM events').n).toBe(1);
  });

  it('truncated or foreign bytes are skipped and a fresh database is created', async () => {
    const { SQL } = await freshDb();
    const store = memoryStore([new Uint8Array(10), new TextEncoder().encode('x'.repeat(2000))]);
    const { db, source, skipped } = await openDatabase(store, SQL);
    expect(source).toBe('fresh');
    expect(skipped).toBe(2);
    expect(schemaVersion(db)).toBe(2);
  });

  it('read-only open does not migrate and blocks writes', async () => {
    const { SQL, db } = await freshDb();
    const store = memoryStore();
    await store.save(db.export());
    const { db: ro } = await openDatabase(store, SQL, { readOnly: true });
    expect(() => ro.run("INSERT INTO meta (key, value) VALUES ('a', 'b')")).toThrow();
    expect(ro).toBeInstanceOf(Db);
  });

  it('store keeps only the newest two copies', async () => {
    const store = memoryStore();
    for (let i = 0; i < 5; i += 1) await store.save(new Uint8Array([i]));
    expect(store.copies).toHaveLength(2);
  });
});
