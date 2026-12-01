// Regression tests for the "charts do not follow the billing cycle" bug: on an install made
// MID-CYCLE the database holds only today's snapshots, yet every time chart must span the whole
// cycle. These run the real collector against the named mock worlds and read the dashboard's view
// model and chart builders; test/e2e/run.mjs checks the same on the rendered page.
import { describe, expect, it } from 'vitest';
import { freshDb } from './helpers.js';
import { createClient } from '../../src/collector/client.js';
import { runCollection } from '../../src/collector/collect.js';
import { dashboardData, popupData } from '../../src/db/queries.js';
import { deriveView } from '../../src/dashboard/view.js';
import { cumulativePoints, extraLine, poolTrend, trendLines } from '../../src/dashboard/chartdata.js';
import { dailyByModel, projectPercent, startOfDay } from '../../src/shared/aggregate.js';
import { namedWorld } from '../mock-server/worlds.js';
import { worldFetch } from '../mock-server/world.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 26, 10, 0, 0);
const MIN = 60 * 1000;

// local days that overlap [start, end), counted without the helper under test
function localDaysIn(start, end) {
  let n = 0;
  for (const d = new Date(start); ; n += 1) {
    d.setHours(0, 0, 0, 0);
    if (d.getTime() >= end) return n;
    d.setDate(d.getDate() + 1);
  }
}

// The extension is installed now: the first run and two more a few minutes apart.
async function installToday(name, { times = [NOW - 10 * MIN, NOW - 5 * MIN, NOW], overrides } = {}) {
  const world = namedWorld(name, NOW, overrides);
  const { db } = await freshDb();
  const client = createClient({ origin: 'https://cursor.com', fetchImpl: worldFetch(world) });
  for (const t of times) {
    world.setNow(t);
    await runCollection({ client, db, now: t, source: 'test' });
  }
  return { world, db, view: deriveView(dashboardData(db, null, NOW), NOW) };
}

describe('midCycleInstall: first installed today, 24 days into a 31-day cycle', () => {
  it('the database really starts today (this is the situation of the report)', async () => {
    const { db, view, world } = await installToday('midCycleInstall');
    expect(view.snapshots.length).toBe(3);
    expect(view.snapshots[0].taken_at).toBeGreaterThan(startOfDay(NOW) - 1);
    expect(db.get('SELECT COUNT(*) AS n FROM events').n).toBe(world.totals().events.length); // backfilled in the first run
  });

  it('every line chart uses the billing cycle as its x domain, not the snapshot range', async () => {
    const { view, world } = await installToday('midCycleInstall');
    const cycleStart = world.cfg.cycleStart;
    expect(view.range.domain).toEqual([cycleStart, cycleStart + 31 * DAY]);
    expect(view.range.domain).toEqual([view.cycle.cycle_start, view.cycle.cycle_end]);
    // the extra and percent charts take exactly this domain; only their points differ
    expect(extraLine(view)[0].x).toBe(cycleStart);
    const trend = poolTrend(view, 'cycle');
    expect(trend.domain).toEqual(view.range.domain);
    expect(trend.cursor.length).toBe(3);
    expect(trend.cursor.every((p) => p.x >= NOW - 10 * MIN)).toBe(true);
  });

  it('every bar chart has one slot per cycle day; the days still to come are empty', async () => {
    const { view } = await installToday('midCycleInstall');
    expect(view.slots.length).toBe(localDaysIn(view.cycle.cycle_start, view.cycle.cycle_end));
    expect(view.slots[0].ts).toBe(startOfDay(view.cycle.cycle_start));
    expect(view.slots.at(-1).future).toBe(true);
    const future = view.slots.filter((d) => d.future);
    expect(future.length).toBeGreaterThan(0);
    expect(future.every((d) => d.cents === 0 && d.requests === 0)).toBe(true);
    expect(view.days.length).toBe(view.slots.length - future.length);
    const models = dailyByModel(view.events, view.slots, 6);
    expect(models.values.length).toBe(view.slots.length);
  });

  it('days without usage are zero, not missing', async () => {
    const { view } = await installToday('midCycleInstall');
    for (const i of [3, 4, 12]) expect(view.days[i]).toMatchObject({ requests: 0, cents: 0, extraCents: 0, coveredCents: 0 });
    expect(view.days.every((d) => Number.isFinite(d.cents))).toBe(true);
  });

  it('the extra cumulative line comes from the events: it steps on exactly the days that had extra spend', async () => {
    const { view, world } = await installToday('midCycleInstall');
    const pts = extraLine(view);
    expect(pts.length).toBe(view.days.length + 1);
    const steps = pts.map((p, i) => (i > 0 && p.y > pts[i - 1].y ? i - 1 : -1)).filter((i) => i >= 0);
    expect(steps).toEqual(world.cfg.extraDays);
    expect(pts.slice(0, 10).every((p) => p.y === 0)).toBe(true); // flat zero before the first extra day
    const eventExtra = world.totals().events.filter((e) => e.kind === 'USAGE_EVENT_KIND_USAGE_BASED').reduce((s, e) => s + e.chargedCents, 0);
    expect(pts.at(-1).y).toBeCloseTo(eventExtra, 1);
    expect(Math.abs(pts.at(-1).y - view.snap.ondemand_used_cents)).toBeLessThanOrEqual(1);
    expect(view.extraCheck).toBeNull();
  });

  it('cumulative trend and projection run across the cycle', async () => {
    const { view } = await installToday('midCycleInstall');
    const t = trendLines(view);
    expect(t.total[0]).toEqual({ x: view.range.start, y: 0 });
    expect(t.total.length).toBe(view.days.length + 1);
    expect(t.total.at(-1).x).toBe(NOW);
    expect(t.projection.at(-1).x).toBe(view.range.end);
    expect(t.projection.at(-1).y).toBeGreaterThan(t.total.at(-1).y);
    expect(cumulativePoints(view, 'cumulativeCoveredCents').at(-1).y).toBe(view.totals.covered);
  });

  it('percent over time: full-cycle axis, real readings only, no invented earlier values', async () => {
    const { view } = await installToday('midCycleInstall');
    const { cursor, other, since } = poolTrend(view, 'cycle');
    expect(since).toBe(cursor[0].x);
    expect(cursor.map((p) => p.y)).toEqual(view.snapshots.map((s) => Math.min(100, s.pct_auto)));
    expect(other.map((p) => p.y)).toEqual(view.snapshots.map((s) => Math.min(100, s.pct_api)));
  });

  it('the per-day table and the popup numbers are right on the same data', async () => {
    const { view, db, world } = await installToday('midCycleInstall');
    const today = world.totals().events.filter((e) => Number(e.timestamp) >= startOfDay(NOW) && Number(e.timestamp) <= NOW);
    const expectedCents = today.reduce((s, e) => s + e.chargedCents, 0);
    expect(view.days.at(-1).cents).toBeCloseTo(expectedCents, 1);
    expect(view.today.cents).toBeCloseTo(expectedCents, 1);
    const popup = popupData(db, NOW);
    expect(popup.today.cents).toBeCloseTo(expectedCents, 1);
    expect(popup.today.requests).toBe(today.length);
    const snap = popup.snapshot;
    const proj = projectPercent({ pct: snap.pct_total, cycleStart: snap.cycle_start, cycleEnd: snap.cycle_end, now: NOW });
    expect(proj).toBeCloseTo((snap.pct_total * 31 * DAY) / (NOW - snap.cycle_start), 6);
    expect(view.totals.cents).toBeCloseTo(world.totals().events.reduce((s, e) => s + e.chargedCents, 0), 1);
  });
});

describe('extraOnlyToday: the only extra spend happened today', () => {
  it('the cumulative line is flat zero over the cycle and steps up on the last day', async () => {
    const { view, world } = await installToday('extraOnlyToday');
    const pts = extraLine(view);
    expect(view.range.domain[1] - view.range.domain[0]).toBe(31 * DAY);
    expect(pts.slice(0, -1).every((p) => p.y === 0)).toBe(true);
    expect(pts.at(-1).y).toBeGreaterThan(0);
    expect(pts.at(-1).y).toBeCloseTo(world.totals().onDemand, 0);
    expect(view.slots.length).toBe(31);
  });
});

describe('cycleRollover: the cycle started today', () => {
  it('the new cycle shows the whole new range with only today filled; the old one stays whole', async () => {
    const { world, db } = await (async () => {
      const world = namedWorld('cycleRollover', NOW);
      const { db } = await freshDb();
      const client = createClient({ origin: 'https://cursor.com', fetchImpl: worldFetch(world) });
      const prevStart = world.cfg.cycleStart - 31 * DAY;
      world.setCycle(prevStart, { extraDays: null });
      world.setNow(NOW - 2 * DAY);
      await runCollection({ client, db, now: NOW - 2 * DAY, source: 'test' });
      world.setCycle(prevStart + 31 * DAY, { extraDays: [] });
      world.setNow(NOW);
      await runCollection({ client, db, now: NOW, source: 'test' });
      return { world, db };
    })();
    const view = deriveView(dashboardData(db, null, NOW), NOW);
    expect(view.isCurrent).toBe(true);
    expect(view.range.domain).toEqual([world.cfg.cycleStart, world.cfg.cycleStart + 31 * DAY]);
    expect(view.slots.length).toBe(localDaysIn(view.cycle.cycle_start, view.cycle.cycle_end));
    expect(view.days.length).toBe(1);
    expect(extraLine(view).every((p) => p.y === 0)).toBe(true);
    expect(trendLines(view).projection).toBeNull(); // 10 h into the cycle: too early for a pace
    const prev = deriveView(dashboardData(db, view.cycles[1].cycle_start, NOW), NOW);
    expect(prev.isCurrent).toBe(false);
    expect(prev.slots.every((d) => !d.future)).toBe(true);
    expect(prev.range.domain[1]).toBe(view.range.start);
  });
});
