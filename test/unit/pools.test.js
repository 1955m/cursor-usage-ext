import { describe, expect, it } from 'vitest';
import {
  basisChanges, blendedSizeCents, clampPct, derivePoolSizes, extraSince, fullSince, isFull, latestUse, poolOfModel, poolReading, poolTotals,
  projectPool, shareOf,
} from '../../src/shared/pools.js';

const MIN = 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 9, 28, 2, 0, 0);

// A reading the way the API reports it. spend* is what each pool has used, in cents; pool* the real sizes.
// A pool at its size reports exactly 100 (clamped) and its further usage is billed as extra, not covered.
function reading(i, { cursorSpend, otherSpend, cursorPool, otherPool, extra = 0, cycle = T0 - DAY }) {
  const cs = Math.min(cursorSpend, cursorPool);
  const os = Math.min(otherSpend, otherPool);
  return {
    taken_at: T0 + i * 5 * MIN,
    cycle_start: cycle,
    pct_total: ((cs + os) / (cursorPool + otherPool)) * 100,
    pct_auto: (cs / cursorPool) * 100,
    pct_api: (os / otherPool) * 100,
    total_spend_cents: cs + os,
    ondemand_used_cents: extra,
  };
}

// The owner's cycle: Other was full ($40 pool) and extra was running; at reading 6 the plan became 5x larger.
function upgradeCycle() {
  const rows = [];
  for (let i = 0; i < 6; i += 1) rows.push(reading(i, { cursorSpend: 19384, otherSpend: 4001, cursorPool: 21000, otherPool: 4000, extra: 16923 }));
  // after the upgrade only Claude (Other) is used: +40, +79, +59 cents
  let other = 4001;
  [0, 40, 79, 59, 120, 340].forEach((step, k) => {
    other += step;
    rows.push(reading(6 + k, { cursorSpend: 19384, otherSpend: other, cursorPool: 105000, otherPool: 20000, extra: 16923 }));
  });
  return rows;
}

describe('poolOfModel', () => {
  it('grok, composer and auto are Cursor models; Claude, GPT, Gemini and the rest are Other', () => {
    for (const m of ['grok-4.7', 'grok-4.7-high-fast', 'Grok-4.5', 'composer-2.5', 'composer', 'auto', 'Auto']) expect(poolOfModel(m)).toBe('cursor');
    for (const m of ['claude-sonnet-5-5-high', 'claude-opus-5-5-medium', 'claude-haiku-5-5-thinking-max', 'gpt-5.6-luna-xhigh', 'gemini-4-argon-medium', 'groker', 'autopilot', '', null, undefined]) {
      expect(poolOfModel(m)).toBe('other');
    }
  });

  it('the API list of Auto-bucket models wins when the model is in it', () => {
    expect(poolOfModel('claude-haiku-5-5-thinking-high', ['claude-haiku-5-5-thinking-high', 'grok-4.7'])).toBe('cursor');
    expect(poolOfModel('Claude-Haiku-5-5-Thinking-High', ['claude-haiku-5-5-thinking-high'])).toBe('cursor');
    expect(poolOfModel('claude-sonnet-5-5-high', ['claude-haiku-5-5-thinking-high'])).toBe('other'); // not in the list: the name rule decides
    expect(poolOfModel('grok-4.7', ['something-else'])).toBe('cursor');
    expect(poolOfModel('grok-4.7', [])).toBe('cursor');
  });
});

describe('derivePoolSizes', () => {
  it('measures the Other pool from steps where only its percent moves, and the Cursor pool from the total', () => {
    const rows = [];
    let other = 1000;
    for (let i = 0; i < 6; i += 1) {
      rows.push(reading(i, { cursorSpend: 5000, otherSpend: other, cursorPool: 105000, otherPool: 20000 }));
      other += 700;
    }
    const sizes = derivePoolSizes(rows);
    for (const s of sizes) expect(s).toMatchObject({ total: 125000, other: 20000, cursor: 105000, source: 'measured' });
  });

  it('uses steps where both percents move', () => {
    const rows = [];
    let c = 0;
    let o = 0;
    for (let i = 0; i < 10; i += 1) {
      rows.push(reading(i, { cursorSpend: c, otherSpend: o, cursorPool: 105000, otherPool: 20000 }));
      c += 1000 + 130 * i;
      o += 300 + 90 * (i % 3);
    }
    const last = derivePoolSizes(rows).at(-1);
    expect(last.total).toBe(125000);
    expect(last.other).toBe(20000);
    expect(last.cursor).toBe(105000);
  });

  it('gives null sizes, never a guess, when nothing can be derived', () => {
    expect(derivePoolSizes([])).toEqual([]);
    const flat = [0, 1, 2].map((i) => reading(i, { cursorSpend: 5000, otherSpend: 1000, cursorPool: 105000, otherPool: 20000 }));
    for (const s of derivePoolSizes(flat)) expect(s).toMatchObject({ total: 125000, cursor: null, other: null, source: null }); // only the total is known
    const blank = [{ taken_at: T0, cycle_start: 1, pct_total: null, pct_auto: null, pct_api: null, total_spend_cents: null }];
    expect(derivePoolSizes(blank)[0]).toMatchObject({ total: null, cursor: null, other: null });
    const tiny = [reading(0, { cursorSpend: 10, otherSpend: 0, cursorPool: 105000, otherPool: 20000 })]; // 0.008 %: too coarse to trust
    expect(derivePoolSizes(tiny)[0].total).toBeNull();
  });

  it('a seed share from the previous cycle gives a provisional size to a cycle that has no measurable step yet', () => {
    const flat = [0, 1].map((i) => reading(i, { cursorSpend: 9000, otherSpend: 3000, cursorPool: 105000, otherPool: 20000 }));
    const [a] = derivePoolSizes(flat, { seedShare: 0.16 });
    expect(a).toMatchObject({ total: 125000, other: 20000, cursor: 105000, source: 'scaled' });
  });

  it('shareOf reads a stored row', () => {
    expect(shareOf({ pool_cursor_cents: 105000, pool_other_cents: 20000 })).toBeCloseTo(0.16, 6);
    expect(shareOf({ pool_cursor_cents: null, pool_other_cents: 20000 })).toBeNull();
  });

  // Review gap 1: a plan change in the middle of a cycle.
  it('plan change mid-cycle: old readings sit on the old basis, new ones on the new, and the change is marked', () => {
    const rows = upgradeCycle();
    const sizes = derivePoolSizes(rows);
    // new basis: measured from the +40/+79/+59/... cent steps while Cursor stayed put
    for (const s of sizes.slice(6)) expect(s).toMatchObject({ total: 125000, other: 20000, cursor: 105000, source: 'measured' });
    // old basis: no step ever moved there, so it borrows the share (one fifth of the new sizes, as the plan scaled)
    for (const s of sizes.slice(0, 6)) expect(s).toMatchObject({ total: 25000, other: 4000, cursor: 21000, source: 'scaled' });
    expect(sizes[5].segment).not.toBe(sizes[6].segment);

    const stored = rows.map((r, i) => ({ ...r, pool_cursor_cents: sizes[i].cursor, pool_other_cents: sizes[i].other }));
    const changes = basisChanges(stored);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ at: rows[6].taken_at, from: { total: 25000, other: 4000 }, to: { total: 125000, other: 20000 } });
    expect(changes[0].factor).toBeCloseTo(5, 6);
    // the same dollars read 93.5 % before and 18.7 % after: on each reading's own basis the used money is the same
    const before = poolReading(stored[5], 'other');
    const after = poolReading(stored[6], 'other');
    expect(before.usedCents).toBeCloseTo(4000, 0);
    expect(after.usedCents).toBeCloseTo(4001, 0);
    expect(poolReading(stored[5], 'cursor').usedCents).toBeCloseTo(poolReading(stored[6], 'cursor').usedCents, 0);
  });

  it('a second plan change is marked as well, and a new billing cycle starts a new segment without a false mark', () => {
    const a = upgradeCycle();
    const next = [];
    let other = 500;
    for (let i = 0; i < 4; i += 1) {
      next.push(reading(20 + i, { cursorSpend: 1000, otherSpend: other, cursorPool: 105000, otherPool: 20000, cycle: T0 + 10 * DAY }));
      other += 400;
    }
    const sizes = derivePoolSizes([...a, ...next]);
    expect(sizes[11].segment).not.toBe(sizes[12].segment);
    expect(sizes[12]).toMatchObject({ total: 125000, other: 20000 });
    const stored = [...a, ...next].map((r, i) => ({ ...r, pool_cursor_cents: sizes[i].cursor, pool_other_cents: sizes[i].other }));
    expect(basisChanges(stored)).toHaveLength(1); // the cycle change keeps the same sizes: no extra mark
    stored.push({ ...next[3], taken_at: next[3].taken_at + 5 * MIN, pool_cursor_cents: 210000, pool_other_cents: 40000 });
    expect(basisChanges(stored)).toHaveLength(2);
  });

  // Review gap 3: Cursor clamps a pool at 100.
  it('the 100 % clamp: steps at a full pool are ignored, so extra spending cannot bend the size', () => {
    const rows = [];
    // Other is full from the start (reports 100 while more usage is billed as extra); Cursor moves a little
    let c = 1000;
    for (let i = 0; i < 6; i += 1) {
      rows.push(reading(i, { cursorSpend: c, otherSpend: 4000 + i * 500, cursorPool: 21000, otherPool: 4000, extra: i * 500 }));
      c += 200;
    }
    expect(rows.every((r) => r.pct_api === 100)).toBe(true);
    const sizes = derivePoolSizes(rows);
    expect(sizes[0].total).toBe(25000); // from the covered spend and the blended percent
    expect(sizes[0].other).toBeNull(); // no measurable step: not guessed from the clamped percent
    expect(isFull(100)).toBe(true);
    expect(isFull(99.99)).toBe(false);
    expect(clampPct(412)).toBe(100); // an old reading above 100 draws as full
    expect(clampPct(-3)).toBe(0);
    expect(clampPct(null)).toBeNull();
  });

  it('a pool that fills during the run is measured only on the steps before it is full', () => {
    const rows = [];
    for (let i = 0; i < 10; i += 1) {
      rows.push(reading(i, { cursorSpend: 3000, otherSpend: 1000 + i * 400, cursorPool: 105000, otherPool: 20000 }));
    }
    // Other keeps growing past its size: reported 100 and the covered spend stops
    for (let i = 10; i < 14; i += 1) rows.push(reading(i, { cursorSpend: 3000, otherSpend: 20000 + (i - 9) * 900, cursorPool: 105000, otherPool: 20000 }));
    const sizes = derivePoolSizes(rows);
    expect(sizes.every((s) => s.other === 20000 && s.cursor === 105000)).toBe(true);
  });
});

describe('poolReading and the headline', () => {
  // Review gap 2: a full pool under a headline that is not full.
  it('a full pool under a non-full headline: the pool says 已用滿 while the blended percent stays below 100', () => {
    const snap = reading(0, { cursorSpend: 19384, otherSpend: 4400, cursorPool: 21000, otherPool: 4000, extra: 16923 });
    snap.pool_cursor_cents = 21000;
    snap.pool_other_cents = 4000;
    expect(snap.pct_total).toBeLessThan(100);
    expect(snap.pct_total).toBeCloseTo(93.54, 2);
    const other = poolReading(snap, 'other');
    const cursor = poolReading(snap, 'cursor');
    expect(other).toMatchObject({ state: 'full', full: true, pctShown: 100, sizeCents: 4000, usedCents: 4000, leftCents: 0 });
    expect(cursor.state).toBe('open');
    expect(cursor.pctShown).toBeCloseTo(92.3, 1);
    expect(cursor.usedCents).toBeCloseTo(19384, 0);
    expect(blendedSizeCents(snap)).toBe(25000);
  });

  it('a missing percent is unknown, never 0; a missing size keeps the percent and drops the money', () => {
    const none = poolReading({ pct_auto: null, pct_api: undefined, pool_cursor_cents: 100, pool_other_cents: 100 }, 'cursor');
    expect(none).toMatchObject({ state: 'unknown', pct: null, pctShown: null, usedCents: null, leftCents: null });
    expect(poolReading(null, 'other').state).toBe('unknown');
    const noSize = poolReading({ pct_auto: 18.5, pct_api: 32.4 }, 'other');
    expect(noSize).toMatchObject({ state: 'open', pct: 32.4, sizeCents: null, usedCents: null });
    expect(blendedSizeCents({ pool_cursor_cents: 100, pool_other_cents: null })).toBeNull();
    expect(poolReading({ pct_api: 0, pool_other_cents: 20000 }, 'other')).toMatchObject({ state: 'open', pct: 0, usedCents: 0 }); // a real 0 stays 0
  });
});

describe('fullSince, extraSince, poolTotals, latestUse', () => {
  const at = (i) => T0 + i * 5 * MIN;
  it('fullSince finds the start of the trailing full run and whether the filling was seen', () => {
    const rows = [50, 80, 100, 100, 100].map((p, i) => ({ taken_at: at(i), pct_api: p }));
    expect(fullSince(rows, 'pct_api')).toEqual({ since: at(2), observed: true });
    const always = [100, 100, 100].map((p, i) => ({ taken_at: at(i), pct_api: p }));
    expect(fullSince(always, 'pct_api')).toEqual({ since: at(0), observed: false });
    const reopened = [100, 100, 18.7].map((p, i) => ({ taken_at: at(i), pct_api: p })); // the upgrade made room again
    expect(fullSince(reopened, 'pct_api')).toBeNull();
    expect(fullSince([], 'pct_api')).toBeNull();
    const gap = [null, 100, 100].map((p, i) => ({ taken_at: at(i), pct_api: p }));
    expect(fullSince(gap, 'pct_api')).toEqual({ since: at(1), observed: false });
  });

  const EXTRA = 'USAGE_EVENT_KIND_USAGE_BASED';
  const COVERED = 'USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS';
  const events = [
    { ts: at(1), model: 'claude-sonnet-5-5-high', kind: COVERED, charged_cents: 300 },
    { ts: at(3), model: 'claude-sonnet-5-5-high', kind: EXTRA, charged_cents: 120 },
    { ts: at(4), model: 'grok-4.7', kind: COVERED, charged_cents: 50 },
    { ts: at(5), model: 'claude-opus-5-5-medium', kind: EXTRA, charged_cents: 80 },
    { ts: at(6), model: 'grok-4.7-high', kind: EXTRA, charged_cents: 10 },
  ];

  it('extraSince adds the extra of one pool from a moment on', () => {
    expect(extraSince(events, 'other', at(0))).toBe(200);
    expect(extraSince(events, 'other', at(4))).toBe(80);
    expect(extraSince(events, 'cursor', at(0))).toBe(10);
    expect(extraSince(events, 'other', at(7))).toBe(0);
    expect(extraSince(events, 'other', at(0), ['claude-opus-5-5-medium'])).toBe(120); // Opus listed as Auto-bucket: Cursor's
  });

  it('poolTotals splits covered and extra per pool', () => {
    const t = poolTotals(events);
    expect(t.other).toMatchObject({ requests: 3, cents: 500, coveredCents: 300, extraCents: 200 });
    expect(t.cursor).toMatchObject({ requests: 2, cents: 60, coveredCents: 50, extraCents: 10 });
    expect(poolTotals([]).cursor).toMatchObject({ requests: 0, cents: 0 });
  });

  it('latestUse is the newest event with its pool', () => {
    expect(latestUse(events)).toEqual({ ts: at(6), model: 'grok-4.7-high', pool: 'cursor', extra: true, cents: 10 });
    expect(latestUse([])).toBeNull();
  });
});

describe('projectPool', () => {
  const cycleStart = T0;
  const cycleEnd = T0 + 30 * DAY;
  it('projects the pool on its own percent, and says when it would be full', () => {
    const p = projectPool({ pct: 30, cycleStart, cycleEnd, now: T0 + 10 * DAY });
    expect(p.pct).toBeCloseTo(90, 6);
    expect(p.fullAt).toBeNull();
    const q = projectPool({ pct: 60, cycleStart, cycleEnd, now: T0 + 10 * DAY });
    expect(q.pct).toBeCloseTo(180, 6);
    expect(q.fullAt).toBe(T0 + (100 / 60) * 10 * DAY);
  });

  it('is null while the cycle is too young, for a full or unknown pool, and for a missing cycle', () => {
    expect(projectPool({ pct: 30, cycleStart, cycleEnd, now: T0 + 3 * 60 * 60 * 1000 })).toBeNull();
    expect(projectPool({ pct: 100, cycleStart, cycleEnd, now: T0 + 10 * DAY })).toBeNull();
    expect(projectPool({ pct: null, cycleStart, cycleEnd, now: T0 + 10 * DAY })).toBeNull();
    expect(projectPool({ pct: 30, cycleStart, cycleEnd: null, now: T0 + 10 * DAY })).toBeNull();
  });
});
