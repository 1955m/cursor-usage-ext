import { describe, expect, it } from 'vitest';
import {
  DAY_MS, csvEscape, dailyBreakdown, dailyByModel, dayKey, daysLeft, downsample, kindBucket, modelShares, nextDay, projectPercent, reduceSeries, startOfDay, toCsv, todayTotals,
} from '../../src/shared/aggregate.js';

const ev = (ts, model, cents, kind = 'USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS', extra = {}) => ({ ts, model, charged_cents: cents, kind, input_tokens: 10, output_tokens: 20, cache_read_tokens: 100, cache_write_tokens: null, ...extra });
const localNoon = (y, m, d) => new Date(y, m - 1, d, 12).getTime();

describe('kind buckets', () => {
  it('plan-covered, extra and anything else as its own bucket', () => {
    expect(kindBucket('USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS')).toBe('covered');
    expect(kindBucket('USAGE_EVENT_KIND_INCLUDED_IN_PRO')).toBe('covered');
    expect(kindBucket('USAGE_EVENT_KIND_USAGE_BASED')).toBe('extra');
    expect(kindBucket('USAGE_EVENT_KIND_SOMETHING_NEW')).toBe('other');
    expect(kindBucket(null)).toBe('other');
  });
});

describe('daily breakdown', () => {
  const cycleStart = new Date(2026, 9, 1).getTime();
  const now = localNoon(2026, 10, 4);
  const events = [
    ev(localNoon(2026, 10, 1), 'a', 100),
    ev(localNoon(2026, 10, 1) + 1000, 'b', 50, 'USAGE_EVENT_KIND_USAGE_BASED'),
    ev(localNoon(2026, 10, 3), 'a', 25, 'USAGE_EVENT_KIND_WEIRD'),
  ];

  it('has a row per local day, split by kind, with running totals', () => {
    const days = dailyBreakdown(events, { cycleStart, cycleEnd: cycleStart + 31 * DAY_MS, now });
    expect(days.map((d) => d.key)).toEqual(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04']);
    expect(days[0]).toMatchObject({ requests: 2, cents: 150, coveredCents: 100, extraCents: 50, otherCents: 0, cumulativeCents: 150 });
    expect(days[1]).toMatchObject({ requests: 0, cents: 0, cumulativeCents: 150 });
    expect(days[2]).toMatchObject({ otherCents: 25, cumulativeCents: 175, cumulativeCoveredCents: 100 });
    expect(days[3].cumulativeCents).toBe(175);
  });

  it('stops at the cycle end for a finished cycle', () => {
    const days = dailyBreakdown(events, { cycleStart, cycleEnd: cycleStart + 2 * DAY_MS, now: cycleStart + 20 * DAY_MS });
    expect(days.length).toBeLessThanOrEqual(3);
  });

  it('nextDay survives daylight saving changes', () => {
    const t = new Date(2026, 2, 8).getTime();
    expect(dayKey(nextDay(t))).toBe('2026-03-09');
    expect(startOfDay(nextDay(t))).toBe(nextDay(t));
  });
});

describe('models', () => {
  const events = [ev(1, 'a', 300), ev(2, 'b', 100, 'USAGE_EVENT_KIND_USAGE_BASED'), ev(3, 'a', 100), ev(4, 'c', 0)];

  it('shares sum to 1, sorted by amount, with covered/extra split', () => {
    const s = modelShares(events);
    expect(s.map((m) => m.model)).toEqual(['a', 'b', 'c']);
    expect(s[0]).toMatchObject({ requests: 2, cents: 400, coveredCents: 400, share: 0.8 });
    expect(s[1].extraCents).toBe(100);
    expect(s.reduce((x, m) => x + m.share, 0)).toBeCloseTo(1);
  });

  it('stacked series: top N plus other, same order as the shares', () => {
    const days = dailyBreakdown(events.map((e) => ({ ...e, ts: localNoon(2026, 10, 1) })), { cycleStart: new Date(2026, 9, 1).getTime(), cycleEnd: null, now: localNoon(2026, 10, 1) });
    const { series, values } = dailyByModel(events.map((e) => ({ ...e, ts: localNoon(2026, 10, 1) })), days, 2);
    expect(series).toEqual(['a', 'b', null]);
    expect(values[0]).toEqual([400, 100, 0]);
  });
});

describe('numbers', () => {
  it('projection scales the percent by the cycle length and waits 12 hours', () => {
    const cycleStart = 0;
    const cycleEnd = 30 * DAY_MS;
    expect(projectPercent({ pct: 20, cycleStart, cycleEnd, now: 10 * DAY_MS })).toBeCloseTo(60);
    expect(projectPercent({ pct: 1, cycleStart, cycleEnd, now: 3 * 60 * 60 * 1000 })).toBeNull();
    expect(projectPercent({ pct: null, cycleStart, cycleEnd, now: 10 * DAY_MS })).toBeNull();
    expect(projectPercent({ pct: 50, cycleStart, cycleEnd, now: 40 * DAY_MS })).toBeCloseTo(50);
  });

  it('days left rounds up and never goes below zero', () => {
    expect(daysLeft(10 * DAY_MS, 9.2 * DAY_MS)).toBe(1);
    expect(daysLeft(10 * DAY_MS, 11 * DAY_MS)).toBe(0);
    expect(daysLeft(null, 0)).toBeNull();
  });

  it('today counts events from local midnight', () => {
    const now = localNoon(2026, 10, 4);
    const t = todayTotals([ev(localNoon(2026, 10, 3), 'a', 10), ev(localNoon(2026, 10, 4) - 3600_000, 'a', 20), ev(now, 'a', 5)], now);
    expect(t).toEqual({ cents: 25, requests: 2 });
  });

  it('downsample keeps the first and last point', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => i);
    const out = downsample(rows, 100);
    expect(out).toHaveLength(100);
    expect(out[0]).toBe(0);
    expect(out[99]).toBe(999);
    expect(downsample([1, 2], 100)).toEqual([1, 2]);
  });

  it('reduceSeries keeps every reading up to the limit and every step above it', () => {
    const rows = Array.from({ length: 3000 }, (_, i) => ({ t: i, v: i < 1500 ? 10 : 20, w: i === 700 ? 5 : 1 }));
    expect(reduceSeries(rows, ['v', 'w'], 5000)).toBe(rows); // under the limit: untouched
    const out = reduceSeries(rows, ['v', 'w'], 100);
    // flat runs collapse to their ends; the step at 700 (and its return at 701) and the step at 1500 stay with their neighbours
    expect(out.map((r) => r.t)).toEqual([0, 699, 700, 701, 1499, 1500, 2999]);
    expect(out[0]).toBe(rows[0]);
    expect(out.at(-1)).toBe(rows.at(-1));
    // a drawn line through the kept points passes through every value of the original series at its step
    expect(out.find((r) => r.t === 700).w).toBe(5);
    expect(reduceSeries(rows.slice(0, 2), ['v'], 1)).toHaveLength(2);
  });

  it('reduceSeries falls back to an even thinning only when the steps alone exceed the limit', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ t: i, v: i }));
    const out = reduceSeries(rows, ['v'], 100);
    expect(out).toHaveLength(100);
    expect(out[0].t).toBe(0);
    expect(out[99].t).toBe(999);
  });

  it('csv escapes quotes, commas and newlines', () => {
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape(null)).toBe('');
    expect(toCsv(['x', 'y'], [[1, 'a\nb']])).toBe('x,y\r\n1,"a\nb"');
  });
});
