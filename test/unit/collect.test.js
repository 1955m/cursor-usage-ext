import { describe, expect, it } from 'vitest';
import { freshDb } from './helpers.js';
import { createClient } from '../../src/collector/client.js';
import { runCollection } from '../../src/collector/collect.js';
import { createWorld, worldFetch } from '../mock-server/world.js';
import { EVENT_PAGE_SIZE } from '../../src/collector/endpoints.js';

const DAY = 24 * 60 * 60 * 1000;
const CYCLE = Date.UTC(2026, 9, 1);
const NOW = CYCLE + 12.5 * DAY;

function setup(worldOpts = {}) {
  const world = createWorld({ cycleStart: CYCLE, now: NOW, eventsPerDay: 8, limitCents: 5000, seed: 3, ...worldOpts });
  const fetchImpl = worldFetch(world);
  const client = createClient({ origin: 'https://cursor.com', fetchImpl });
  return { world, fetchImpl, client };
}

async function collect(db, client, now = NOW, extra = {}) {
  const raw = {};
  const summary = await runCollection({ client, db, now, source: 'test', saveRaw: async (id, json) => { raw[id] = json; }, ...extra });
  return { summary, raw };
}

describe('runCollection against the synthetic server', () => {
  it('writes one snapshot that matches the server and every event once', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    const { summary } = await collect(db, client);
    const t = world.totals();
    expect(summary.ok).toBe(true);
    const snap = db.get('SELECT * FROM snapshots');
    expect(snap.cycle_start).toBe(CYCLE);
    expect(snap.pct_total).toBeCloseTo(Math.round(t.pct * 100) / 100, 2);
    expect(snap.plan_limit_cents).toBe(5000);
    expect(snap.total_spend_cents).toBe(Math.round(t.spend));
    expect(snap.ondemand_used_cents).toBe(Math.round(t.onDemand));
    expect(snap.hard_limit_cents).toBe(10000);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(t.events.length);
    const sum = db.get('SELECT SUM(charged_cents) AS s FROM events').s;
    expect(sum).toBeCloseTo(t.spend, 1);
    expect(db.get('SELECT COUNT(*) AS n FROM model_aggregates').n).toBeGreaterThan(3);
    expect(db.get('SELECT agg_total_cents FROM cycles WHERE cycle_start = ?', [CYCLE]).agg_total_cents).toBeGreaterThan(0);
    expect(db.get('SELECT COUNT(*) AS n FROM daily_analytics').n).toBeGreaterThan(5);
    expect(db.get('SELECT COUNT(*) AS n FROM plan_history').n).toBe(1);
    expect(db.get('SELECT COUNT(*) AS n FROM limits_history').n).toBe(1);
    expect(db.all('SELECT kind FROM extras ORDER BY kind').map((r) => r.kind)).toEqual(['legacy_usage', 'pricing', 'team_spend']);
  });

  it('only ever contacts the API origin, with the browser session and the id headers it needs', async () => {
    const { db } = await freshDb();
    const { client, fetchImpl } = setup();
    await collect(db, client);
    expect(new Set(fetchImpl.seen.map((r) => r.origin))).toEqual(new Set(['https://cursor.com']));
    expect(fetchImpl.seen.every((r) => r.credentials === 'include')).toBe(true);
    const events = fetchImpl.seen.find((r) => r.path.endsWith('get-filtered-usage-events'));
    expect(events.body).toMatchObject({ teamId: 1000001, userId: 2000001, page: 1, pageSize: EVENT_PAGE_SIZE });
    expect(events.body.startDate).toBe(String(CYCLE));
    expect(fetchImpl.seen.find((r) => r.path.endsWith('get-plan-info')).headers['x-cursor-team-id']).toBe('1000001');
  });

  it('re-running never double counts, and a later run adds only the new events', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    await collect(db, client, NOW);
    const first = db.get('SELECT COUNT(*) AS n, SUM(charged_cents) AS s FROM events');
    await collect(db, client, NOW + 60_000);
    expect(db.get('SELECT COUNT(*) AS n, SUM(charged_cents) AS s FROM events')).toEqual(first);
    world.setNow(NOW + 2 * DAY);
    const { summary } = await collect(db, client, NOW + 2 * DAY);
    const t = world.totals();
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(t.events.length);
    expect(summary.newEvents).toBe(t.events.length - first.n);
    expect(db.get('SELECT COUNT(*) AS n FROM snapshots').n).toBe(3);
  });

  it('follows paging until every event of the cycle is stored', async () => {
    const { db } = await freshDb();
    const { world, client, fetchImpl } = setup({ eventsPerDay: 60, cycleDays: 30 });
    world.setNow(CYCLE + 29.9 * DAY);
    await collect(db, client, CYCLE + 29.9 * DAY);
    const t = world.totals();
    expect(t.events.length).toBeGreaterThan(EVENT_PAGE_SIZE);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(t.events.length);
    expect(fetchImpl.seen.filter((r) => r.path.endsWith('get-filtered-usage-events')).length).toBeGreaterThanOrEqual(2);
  });

  it('a revised event cost replaces the old row inside the fetched window', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    await collect(db, client);
    const ev = world.allEvents().find((e) => Number(e.timestamp) <= NOW);
    ev.chargedCents += 50;
    await collect(db, client, NOW + 120_000);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(world.totals().events.length);
    expect(db.get('SELECT SUM(charged_cents) AS s FROM events').s).toBeCloseTo(world.totals().spend, 1);
  });

  it('a signed-out session stops after the first call: one request, a clear flag, no data written', async () => {
    const { db } = await freshDb();
    const { world, client, fetchImpl } = setup();
    world.mode = 'unauthorized';
    const { summary } = await collect(db, client);
    expect(summary.signedOut).toBe(true);
    expect(summary.ok).toBe(false);
    expect(fetchImpl.seen).toHaveLength(1);
    expect(db.get('SELECT COUNT(*) AS n FROM snapshots').n).toBe(0);
    expect(db.get('SELECT error_class FROM fetch_log').error_class).toBe('unauthorized');
  });

  it('a redirect to a web page counts as signed out', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    world.mode = 'html';
    expect((await collect(db, client)).summary.signedOut).toBe(true);
  });

  it('a server error or garbage stops the run after the probe, without throwing', async () => {
    for (const mode of ['error', 'ratelimit', 'garbage']) {
      const { db } = await freshDb();
      const { world, client, fetchImpl } = setup();
      world.mode = mode;
      const { summary } = await collect(db, client);
      expect(summary.ok).toBe(false);
      expect(summary.aborted).toBe(true);
      expect(fetchImpl.seen).toHaveLength(1);
    }
  });

  it('one failing endpoint never blocks the others', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    const inner = world.handle;
    world.handle = (req) => (req.path.includes('hard-limit') || req.path.includes('aggregated') ? { status: 500, body: {} } : inner(req));
    const { summary } = await collect(db, client);
    expect(summary.ok).toBe(true);
    expect(summary.results.hardLimit.ok).toBe(false);
    expect(summary.results.aggregates.errorClass).toBe('server');
    expect(summary.results.events.ok).toBe(true);
    expect(db.get('SELECT hard_limit_cents FROM snapshots').hard_limit_cents).toBeNull();
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBeGreaterThan(0);
  });

  it('an endpoint answering with an unexpected shape is a parse error, not a crash', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    const inner = world.handle;
    world.handle = (req) => (req.path.includes('get-filtered-usage-events') ? { status: 200, body: 'surprise' } : inner(req));
    const { summary } = await collect(db, client);
    expect(summary.ok).toBe(true);
    expect(summary.results.events.ok).toBe(false);
  });

  it('keeps the previous team id when a later teams call fails softly, and still collects', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    await collect(db, client);
    const inner = world.handle;
    world.handle = (req) => (req.path.endsWith('/dashboard/teams') ? { status: 404, body: {} } : inner(req));
    const { summary } = await collect(db, client, NOW + 60_000);
    expect(summary.ok).toBe(true);
    expect(db.get('SELECT COUNT(*) AS n FROM snapshots').n).toBe(2);
  });

  it('skips a run that follows the last snapshot too closely (alarm fired twice)', async () => {
    const { db } = await freshDb();
    const { client, fetchImpl } = setup();
    await collect(db, client, NOW);
    const calls = fetchImpl.seen.length;
    const { summary } = await collect(db, client, NOW + 20_000, { minGapMs: 60_000 });
    expect(summary.skipped).toBe('too_soon');
    expect(fetchImpl.seen).toHaveLength(calls);
  });

  it('a new billing cycle starts a new cycle row; the old one keeps its numbers', async () => {
    const { db } = await freshDb();
    const { world, client } = setup();
    await collect(db, client);
    const next = CYCLE + 30 * DAY;
    world.setCycle(next, { now: next + 2 * DAY });
    await collect(db, client, next + 2 * DAY);
    const cycles = db.all('SELECT cycle_start, last_pct_total FROM cycles ORDER BY cycle_start');
    expect(cycles.map((c) => c.cycle_start)).toEqual([CYCLE, next]);
    expect(cycles[0].last_pct_total).toBeGreaterThan(cycles[1].last_pct_total);
    expect(db.get('SELECT COUNT(*) AS n FROM events WHERE ts < ?', [next]).n).toBeGreaterThan(0);
  });

  it('a teamless account still gets a snapshot', async () => {
    const { db } = await freshDb();
    const { client, fetchImpl } = setup({ teamless: true });
    const { summary } = await collect(db, client);
    expect(summary.ok).toBe(true);
    const summaryCall = fetchImpl.seen.find((r) => r.path === '/api/usage-summary');
    expect(summaryCall.query.teamId).toBeUndefined();
    expect(fetchImpl.seen.some((r) => r.path.endsWith('get-team-spend'))).toBe(false);
  });

  it('stores raw responses through the callback and logs every attempt', async () => {
    const { db } = await freshDb();
    const { client } = setup();
    const { raw } = await collect(db, client);
    expect(Object.keys(raw)).toEqual(expect.arrayContaining(['teams', 'summary', 'period', 'events', 'aggregates']));
    const logged = db.all('SELECT DISTINCT endpoint FROM fetch_log').map((r) => r.endpoint);
    expect(logged).toEqual(expect.arrayContaining(['teams', 'summary', 'period', 'events', 'aggregates', 'userAnalytics']));
  });
});
