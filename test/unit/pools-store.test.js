// The pool sizes through the whole path: mock service -> collector -> database -> view model.
// Covers the three situations the review found untested: a plan change in the middle of a cycle,
// a full pool under a headline that is not full, and the 100 % clamp.
import { describe, expect, it, vi } from 'vitest';
import { freshDb } from './helpers.js';
import { createClient } from '../../src/collector/client.js';
import { runCollection } from '../../src/collector/collect.js';
import { Db, loadSql } from '../../src/db/sqlite.js';
import { migrate, parseMigrations, schemaVersion } from '../../src/db/migrations.js';
import { backfillPoolSizes, getMeta, POOL_BACKFILL_KEY, refreshPoolSizes } from '../../src/db/repo.js';
import { dashboardData, popupData, snapshotsInCycle } from '../../src/db/queries.js';
import { deriveView } from '../../src/dashboard/view.js';
import { basisChanges, fullSince, poolReading } from '../../src/shared/pools.js';
import { createWorld, worldFetch } from '../mock-server/world.js';

// Each test runs a few hundred collector runs; give them room when the whole suite runs in parallel.
vi.setConfig({ testTimeout: 60000 });

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const CYCLE = Date.UTC(2026, 9, 1);
const UPGRADE = CYCLE + 8 * DAY;
const NOW = CYCLE + 10 * DAY;

// $210 Cursor + $40 Other, and from day 8 five times as much (the owner's upgrade).
const POOLS = [
  { from: CYCLE, cursor: 21000, other: 4000 },
  { from: UPGRADE, cursor: 105000, other: 20000 },
];

async function collectEvery(world, { from = CYCLE + 12 * HOUR, to = NOW, step = 6 * HOUR } = {}) {
  const { db } = await freshDb();
  const client = createClient({ origin: 'https://cursor.com', fetchImpl: worldFetch(world) });
  for (let t = from; t <= to; t += step) {
    world.setNow(t);
    await runCollection({ client, db, now: t, source: 'test' });
  }
  return db;
}

// The mock service rounds the spend to whole cents, so a derived size is right to within a few cents.
const near = (actual, expected, tolerance = 8) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tolerance);
const rowsOf = (db) => db.all('SELECT * FROM snapshots ORDER BY taken_at, id');

describe('schema migration 2', () => {
  it('adds the two pool columns and keeps the readings that were already stored', async () => {
    const SQL = await loadSql();
    const db = new Db(SQL);
    migrate(db, parseMigrations().slice(0, 1));
    expect(schemaVersion(db)).toBe(1);
    db.run('INSERT INTO snapshots (taken_at, cycle_start, pct_total, pct_auto, pct_api, total_spend_cents) VALUES (?, ?, ?, ?, ?, ?)', [1000, 5, 93.54, 92.3, 100, 23385]);
    expect(migrate(db)).toEqual([2]);
    expect(schemaVersion(db)).toBe(2);
    expect(db.get('SELECT * FROM snapshots')).toMatchObject({ taken_at: 1000, pct_total: 93.54, pct_api: 100, total_spend_cents: 23385, pool_cursor_cents: null, pool_other_cents: null });
  });
});

describe('plan change mid-cycle, through the collector', () => {
  it('stores the pool sizes of every reading on the basis it was read on, and marks the change', async () => {
    const world = createWorld({ cycleStart: CYCLE, now: NOW, pools: POOLS, seed: 31, eventsPerDay: 30, dayWindow: [0, 23] });
    const db = await collectEvery(world);
    const rows = rowsOf(db);
    expect(rows.length).toBeGreaterThan(30);
    const before = rows.filter((r) => r.taken_at < UPGRADE);
    const after = rows.filter((r) => r.taken_at >= UPGRADE);
    expect(before.length).toBeGreaterThan(10);
    expect(after.length).toBeGreaterThan(5);
    // every reading has sizes; the old ones are one fifth of the new ones
    for (const r of before) { near(r.pool_cursor_cents, 21000); near(r.pool_other_cents, 4000); }
    for (const r of after) { near(r.pool_cursor_cents, 105000, 40); near(r.pool_other_cents, 20000, 40); }
    const changes = basisChanges(rows);
    expect(changes).toHaveLength(1);
    expect(changes[0].at).toBeGreaterThanOrEqual(UPGRADE);
    expect(changes[0].at).toBeLessThan(UPGRADE + 12 * HOUR);
    expect(changes[0].factor).toBeCloseTo(5, 1);
    // the dashboard's series keeps the change, and the view says the same
    const view = deriveView(dashboardData(db, null, NOW), NOW);
    expect(basisChanges(view.snapshots)).toHaveLength(1);
    near(poolReading(view.latest, 'other').sizeCents, 20000, 40);
  });

  it('percent falls at the upgrade while the money used stays: the same dollars on two bases', async () => {
    const world = createWorld({ cycleStart: CYCLE, now: NOW, pools: POOLS, seed: 31, eventsPerDay: 30, dayWindow: [0, 23] });
    const db = await collectEvery(world);
    const rows = rowsOf(db);
    const last = rows.filter((r) => r.taken_at < UPGRADE).at(-1);
    const first = rows.find((r) => r.taken_at >= UPGRADE);
    expect(first.pct_api).toBeLessThan(last.pct_api);
    const usedBefore = poolReading(last, 'other').usedCents;
    const usedAfter = poolReading(first, 'other').usedCents;
    expect(usedAfter).toBeGreaterThanOrEqual(usedBefore - 1);
    expect(usedAfter).toBeLessThan(usedBefore + 3000); // the usage of one 6-hour step at most
  });
});

describe('a full pool under a headline that is not full', () => {
  it('the Other pool reads 100 and is full while the blended percent is still below 100', async () => {
    // a small Cursor pool next to the Other pool: Other fills on day 8 while the blend is still under 100
    const world = createWorld({ cycleStart: CYCLE, now: NOW, pools: [{ from: CYCLE, cursor: 700, other: 4000 }], seed: 31, eventsPerDay: 30, dayWindow: [0, 23] });
    const db = await collectEvery(world);
    const latest = rowsOf(db).at(-1);
    expect(latest.pct_api).toBe(100);
    expect(latest.pct_total).toBeLessThan(100);
    expect(latest.pct_total).toBeGreaterThan(80);
    expect(latest.pct_auto).toBeLessThan(100);
    const other = poolReading(latest, 'other');
    const cursor = poolReading(latest, 'cursor');
    expect(other.state).toBe('full');
    expect(cursor.state).toBe('open');
    near(other.sizeCents, 4000);
    // extra is already running although the headline is not 100
    expect(latest.ondemand_used_cents).toBeGreaterThan(0);
    const view = deriveView(dashboardData(db, null, NOW), NOW);
    expect(view.events.some((e) => e.kind === 'USAGE_EVENT_KIND_USAGE_BASED' && /^claude/.test(e.model))).toBe(true);
    expect(view.events.some((e) => e.kind === 'USAGE_EVENT_KIND_USAGE_BASED' && /^grok/.test(e.model))).toBe(false);
    const run = fullSince(snapshotsInCycle(db, CYCLE), 'pct_api');
    expect(run).not.toBeNull();
    expect(run.observed).toBe(true); // the readings saw the pool fill
    expect(popupData(db, NOW).snapshot.pct_api).toBe(100);
  });
});

describe('the 100 % clamp', () => {
  it('a pool never reads above 100 and usage past it only shows in the extra spend', async () => {
    const world = createWorld({ cycleStart: CYCLE, now: NOW, pools: [POOLS[0]], seed: 31, eventsPerDay: 30, dayWindow: [0, 23] });
    const db = await collectEvery(world);
    const rows = rowsOf(db);
    expect(Math.max(...rows.map((r) => r.pct_api))).toBe(100);
    expect(Math.max(...rows.map((r) => r.pct_auto))).toBeLessThanOrEqual(100);
    const full = rows.filter((r) => r.pct_api === 100);
    expect(full.length).toBeGreaterThan(8);
    expect(full.at(-1).ondemand_used_cents).toBeGreaterThan(full[0].ondemand_used_cents); // usage went on, only the extra grew
    expect(full.at(-1).total_spend_cents).toBeLessThanOrEqual(4600); // the covered spend stops at the pool; the rest went to extra
    // sizes stay right although the clamped percent carries no information
    for (const r of rows) near(r.pool_other_cents, 4000);
  });
});

describe('backfill and refresh', () => {
  it('fills the readings stored before the update, once', async () => {
    const world = createWorld({ cycleStart: CYCLE, now: NOW, pools: POOLS, seed: 31, eventsPerDay: 30, dayWindow: [0, 23] });
    const db = await collectEvery(world, { to: NOW - 6 * HOUR });
    // the database as the previous version left it: no sizes, no marker
    db.run('UPDATE snapshots SET pool_cursor_cents = NULL, pool_other_cents = NULL');
    db.run('DELETE FROM meta WHERE key = ?', [POOL_BACKFILL_KEY]);
    expect(rowsOf(db).every((r) => r.pool_other_cents == null)).toBe(true);
    const client = createClient({ origin: 'https://cursor.com', fetchImpl: worldFetch(world) });
    world.setNow(NOW);
    await runCollection({ client, db, now: NOW, source: 'test' });
    expect(rowsOf(db).every((r) => r.pool_other_cents != null && r.pool_cursor_cents != null)).toBe(true);
    expect(getMeta(db, POOL_BACKFILL_KEY)).not.toBeNull();
    expect(backfillPoolSizes(db)).toBe(0); // the marker keeps it from running again
  });

  it('refreshPoolSizes changes nothing when the stored sizes are already right', async () => {
    const world = createWorld({ cycleStart: CYCLE, now: NOW, pools: POOLS, seed: 31, eventsPerDay: 30, dayWindow: [0, 23] });
    const db = await collectEvery(world);
    expect(refreshPoolSizes(db, CYCLE)).toBe(0);
  });

  it('a reading without percents gets no sizes, never zeros', async () => {
    const { db } = await freshDb();
    db.run('INSERT INTO snapshots (taken_at, cycle_start, pct_total, pct_auto, pct_api, total_spend_cents) VALUES (?, ?, NULL, NULL, NULL, NULL)', [1000, CYCLE]);
    expect(refreshPoolSizes(db, CYCLE)).toBe(0);
    expect(db.get('SELECT pool_cursor_cents AS c, pool_other_cents AS o FROM snapshots')).toEqual({ c: null, o: null });
  });
});
