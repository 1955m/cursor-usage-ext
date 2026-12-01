import { describe, expect, it } from 'vitest';
import { DAY_MS, cycleRange, dayKey, nextDay, startOfDay } from '../../src/shared/cycle.js';
import { dailyBreakdown, extraCheck } from '../../src/shared/aggregate.js';

const local = (y, m, d, h = 0) => new Date(y, m - 1, d, h).getTime();

describe('cycleRange: the one x range every time chart uses', () => {
  const cycleStart = local(2026, 10, 2);
  const cycleEnd = local(2026, 11, 2);
  const now = local(2026, 10, 26, 10);

  it('the domain is the billing cycle, start inclusive to end exclusive', () => {
    const r = cycleRange({ cycleStart, cycleEnd, now });
    expect(r.domain).toEqual([cycleStart, cycleEnd]);
    expect(r.start).toBe(cycleStart);
    expect(r.end).toBe(cycleEnd);
  });

  it('has one slot per local day of the cycle, the days still to come marked future', () => {
    const r = cycleRange({ cycleStart, cycleEnd, now });
    expect(r.days.length).toBe(31);
    expect(r.days[0].key).toBe('2026-10-02');
    expect(r.days[30].key).toBe('2026-11-01');
    expect(r.days.filter((d) => !d.future).length).toBe(25); // 10/02 .. 10/26 (today is not future)
    expect(r.days[24]).toMatchObject({ key: '2026-10-26', future: false });
    expect(r.days[25]).toMatchObject({ key: '2026-10-27', future: true });
  });

  it('a cycle that starts at noon touches 32 local days, the first and last partly', () => {
    const r = cycleRange({ cycleStart: local(2026, 10, 2, 12), cycleEnd: local(2026, 11, 2, 12), now });
    expect(r.days.length).toBe(32);
    expect(r.domain[0]).toBe(local(2026, 10, 2, 12));
    expect(r.days[31].key).toBe('2026-11-02');
  });

  it('a past cycle has no future days; no known end runs through today', () => {
    expect(cycleRange({ cycleStart, cycleEnd, now: cycleEnd + 3 * DAY_MS }).days.every((d) => !d.future)).toBe(true);
    const open = cycleRange({ cycleStart, cycleEnd: null, now });
    expect(open.end).toBe(nextDay(now));
    expect(open.days.at(-1).key).toBe('2026-10-26');
  });

  it('day slots are contiguous local days (DST safe)', () => {
    const r = cycleRange({ cycleStart: local(2026, 3, 1), cycleEnd: local(2026, 4, 5), now: local(2026, 4, 10) });
    for (let i = 1; i < r.days.length; i += 1) expect(r.days[i].ts).toBe(r.days[i - 1].end);
    expect(r.days.every((d) => startOfDay(d.ts) === d.ts && dayKey(d.ts) === d.key)).toBe(true);
  });

  it('a broken cycle row cannot ask for thousands of slots', () => {
    expect(cycleRange({ cycleStart: 0, cycleEnd: 1e13, now: 1e13 }).days.length).toBeLessThanOrEqual(400);
  });
});

describe('dailyBreakdown over the whole cycle', () => {
  const cycleStart = local(2026, 10, 2);
  const cycleEnd = local(2026, 11, 2);
  const now = local(2026, 10, 26, 10);
  const ev = (ts, cents, kind) => ({ ts, charged_cents: cents, kind, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });
  const events = [
    ev(local(2026, 10, 9, 12), 100, 'USAGE_EVENT_KIND_USAGE_BASED'),
    ev(local(2026, 10, 12, 12), 40, 'USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS'),
    ev(local(2026, 10, 26, 9), 30, 'USAGE_EVENT_KIND_USAGE_BASED'),
  ];

  it('all: true gives a slot for every cycle day; the default stops at today', () => {
    expect(dailyBreakdown(events, { cycleStart, cycleEnd, now }, { all: true }).length).toBe(31);
    expect(dailyBreakdown(events, { cycleStart, cycleEnd, now }).length).toBe(25);
  });

  it('zero-fills days without usage and keeps running totals, extra included', () => {
    const days = dailyBreakdown(events, { cycleStart, cycleEnd, now }, { all: true });
    expect(days[0]).toMatchObject({ key: '2026-10-02', cents: 0, requests: 0, cumulativeExtraCents: 0, future: false });
    expect(days[7]).toMatchObject({ key: '2026-10-09', extraCents: 100, cumulativeExtraCents: 100 });
    expect(days[8]).toMatchObject({ extraCents: 0, cumulativeExtraCents: 100 });
    expect(days[10]).toMatchObject({ coveredCents: 40, cumulativeCoveredCents: 40, cumulativeExtraCents: 100 });
    expect(days[24]).toMatchObject({ key: '2026-10-26', cumulativeExtraCents: 130 });
    expect(days[30]).toMatchObject({ key: '2026-11-01', future: true, cents: 0 });
  });
});

describe('extraCheck: the API total against the events', () => {
  it('stays quiet within rounding and reports a real difference', () => {
    expect(extraCheck(2183, 2182.6)).toBeNull();
    expect(extraCheck(null, 100)).toBeNull();
    expect(extraCheck(2183, 2100)).toEqual({ api: 2183, events: 2100, diff: 83 });
  });
});
