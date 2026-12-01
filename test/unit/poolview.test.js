// The text both screens print about the two pools: one function, so the popup and the dashboard agree.
import { describe, expect, it } from 'vitest';
import { poolsView, poolMoney } from '../../src/shared/poolview.js';
import { hourlyByModel, startOfDay } from '../../src/shared/aggregate.js';
import { poolTrend } from '../../src/dashboard/chartdata.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const CYCLE = Date.UTC(2026, 9, 1);
const NOW = CYCLE + 10 * DAY + 15 * HOUR;
const PLAN = { name: 'Team', autoBucketModels: ['grok-code-fast', 'composer-1'] };

// A reading the way the collector stores it, with the pool sizes of that moment.
const reading = (at, o = {}) => ({
  taken_at: at, cycle_start: CYCLE, cycle_end: CYCLE + 31 * DAY, pct_total: 70, pct_auto: 45, pct_api: 100,
  total_spend_cents: 7000, ondemand_used_cents: 1200, pool_cursor_cents: 5000, pool_other_cents: 5000, ...o,
});
const event = (ts, model, kind, cents) => ({ ts, model, kind, charged_cents: cents });
const EXTRA = 'USAGE_EVENT_KIND_USAGE_BASED';
const INCLUDED = 'USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS';

describe('poolsView', () => {
  const rows = [reading(NOW - 2 * DAY, { pct_api: 90, ondemand_used_cents: 0 }), reading(NOW - HOUR)];
  const events = [
    event(NOW - 3 * HOUR, 'claude-sonnet-5', EXTRA, 800),
    event(NOW - 2 * HOUR, 'claude-sonnet-5', EXTRA, 400),
    event(NOW - HOUR, 'grok-code-fast', INCLUDED, 50),
  ];
  const view = poolsView({ snap: rows[1], rows, events, latestEvent: events[2], plan: PLAN, now: NOW });

  it('says a pool is full while the headline is not, and keeps the other open', () => {
    const [cursor, other] = view.cards;
    expect(other.state).toBe('full');
    expect(other.pctText).toBe('100%');
    expect(cursor.state).toBe('open');
    expect(cursor.pctText).toBe('45%');
    expect(view.blended.pctText).toBe('70%'); // the blend stays what the API says, after the two pools
  });

  it('puts the extra spend on the pool that is full, and the parts add up to the API total', () => {
    expect(view.extra.valueText).toBe('$12.00');
    expect(view.extra.parts.map((p) => p.which)).toEqual(['other']);
  });

  it('names the newest use with its pool, and never prints a fixed $20', () => {
    expect(view.latest.model).toBe('grok-code-fast');
    expect(view.latest.poolLabel).toBe('Cursor models');
    const text = JSON.stringify(view);
    expect(text.match(/.{0,60}\$20(?![\d,.]).{0,20}/)?.[0]).toBeUndefined();
    expect(view.blended.planName).toContain('Team');
  });

  it('shows the pool sizes as an estimate from the stored readings', () => {
    expect(view.cards[0].ofText).toContain('about');
    expect(view.cards[0].ofText).toContain(poolMoney(5000));
    expect(view.blended.sizeCents).toBe(10000);
  });
});

describe('poolsView with missing numbers', () => {
  it('falls back to the percent alone when no size can be derived; never 0', () => {
    const snap = reading(NOW - HOUR, { pool_cursor_cents: null, pool_other_cents: null, pct_auto: null, total_spend_cents: null });
    const v = poolsView({ snap, rows: [snap], events: [], plan: { name: null, autoBucketModels: [] }, now: NOW });
    expect(v.cards[0].pctText).toBe('—');
    expect(v.cards[0].barPct).toBeNull();
    expect(v.cards[0].ofText).toBeNull();
    expect(v.cards[0].state).toBe('unknown');
    expect(v.cards[1].ofText).toBeNull();
    expect(v.cards[1].pctText).toBe('100%');
  });
});

describe('plan change marker', () => {
  it('names the change, with both amounts, once the size jumps', () => {
    const before = [reading(NOW - 3 * DAY), reading(NOW - 3 * DAY + HOUR)];
    const after = [reading(NOW - HOUR, { pool_cursor_cents: 25000, pool_other_cents: 25000, pct_auto: 8, pct_api: 20 })];
    const rows = [...before, ...after];
    const v = poolsView({ snap: rows.at(-1), rows, events: [], plan: PLAN, now: NOW });
    expect(v.changeNote).toContain('$100');
    expect(v.changeNote).toContain('$500');
    expect(v.blended.sizeCents).toBe(50000);
  });
});

describe('poolTrend and hourlyByModel', () => {
  it('draws only real readings, the percent clamped at 100, with the plan change as a mark', () => {
    const rows = [
      reading(NOW - 3 * DAY),
      reading(NOW - 2 * HOUR, { pool_cursor_cents: 25000, pool_other_cents: 25000, pct_api: 130 }),
      reading(NOW - HOUR, { pool_cursor_cents: 25000, pool_other_cents: 25000, pct_api: 100 }),
    ];
    const v = { now: NOW, snapshots: rows, range: { domain: [CYCLE, CYCLE + 31 * DAY] } };
    const cycle = poolTrend(v, 'cycle');
    expect(cycle.other.map((p) => p.y)).toEqual([100, 100, 100]);
    expect(cycle.marks).toHaveLength(1);
    const today = poolTrend(v, 'today');
    expect(today.domain).toEqual([startOfDay(NOW), startOfDay(NOW) + DAY]);
    expect(today.cursor.length).toBeGreaterThanOrEqual(2); // the readings of today, plus the last one before it at the start
  });

  it('sums the spend per hour of today by model, the rest as other', () => {
    const dayStart = startOfDay(NOW);
    const ev = [
      { ts: dayStart + 2 * HOUR + 5, model: 'a', charged_cents: 100 },
      { ts: dayStart + 2 * HOUR + 9, model: 'b', charged_cents: 50 },
      { ts: dayStart + 5 * HOUR, model: 'a', charged_cents: 25 },
    ];
    const out = hourlyByModel(ev, dayStart, NOW, 1);
    expect(out.hours).toHaveLength(24);
    expect(out.series).toEqual(['a', null]);
    expect(out.values[2]).toEqual([100, 50]);
    expect(out.values[5]).toEqual([25, 0]);
    expect(out.hours[23].future).toBe(true);
  });
});
