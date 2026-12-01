// The two included-usage pools and the extra (on-demand) spend that starts when one is full.
// Pure arithmetic over stored rows: no I/O, no DOM, no strings (words live in poolview.js and the locale tables).
//
// Cursor keeps two monthly pools per seat:
//   cursor  "Cursor models"  Grok, Composer and Auto. The API calls its percent `autoPercentUsed`.
//   other   "Other models"    Claude, GPT, Gemini and other third-party models. The API calls it `apiPercentUsed`.
// The API reports a pool's PERCENT only (clamped at 100 once the pool is used up); the pool's size in money is
// never given. It is derived from the stored readings (see derivePoolSizes) and always shown as an estimate.
import { kindBucket } from './aggregate.js';

export const POOL = Object.freeze({ cursor: 'cursor', other: 'other' });
export const POOLS = Object.freeze([POOL.cursor, POOL.other]);

// Cursor clamps a pool at exactly 100; anything within rounding of it counts as full.
export const FULL_PCT = 99.995;
// A basis change (a plan upgrade) moves the pool size by far more than this; rounding noise stays below it.
const BASIS_TOLERANCE = 0.02;
// Below this percent the total pool (spend / percent) is too coarse to trust.
const MIN_PCT_FOR_SIZE = 0.5;
// A pool size is only measured once the two percents have moved this many points apart in total.
const MIN_SPREAD_POINTS = 0.5;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const isFull = (pct) => num(pct) != null && pct >= FULL_PCT;

// The percent as a bar can show it: 0..100, null stays null (an unknown pool is never drawn as 0).
export const clampPct = (pct) => (num(pct) == null ? null : Math.min(100, Math.max(0, pct)));

/* ------------------------------------------------------------- model to pool */
const CURSOR_NAME = /^(grok|composer)(?![a-z])/i;

/**
 * Which pool a model draws from. The API's own list of Auto-bucket models wins when the model is in it;
 * otherwise grok-*, composer-* and auto are Cursor models and everything else is an Other model.
 * (Named third-party models used inside a subagent can draw from Other even when the chat model is Grok;
 * the events carry only the model name, so that case cannot be told apart.)
 */
export function poolOfModel(model, autoBucketModels = []) {
  const name = typeof model === 'string' ? model.trim() : '';
  if (!name) return POOL.other;
  const lower = name.toLowerCase();
  if (Array.isArray(autoBucketModels) && autoBucketModels.some((m) => typeof m === 'string' && m.trim().toLowerCase() === lower)) return POOL.cursor;
  if (lower === 'auto' || CURSOR_NAME.test(name)) return POOL.cursor;
  return POOL.other;
}

// The plan facts the pool screens need, from a plan_history row: the plan's name and the API's own list of
// Auto-bucket models (kept in extra_json). A corrupt record means no list: the model names decide.
export function planFactsOf(row) {
  let autoBucketModels = [];
  try {
    const extra = row && row.extra_json ? JSON.parse(row.extra_json) : null;
    if (extra && Array.isArray(extra.autoBucketModels)) autoBucketModels = extra.autoBucketModels.filter((m) => typeof m === 'string');
  } catch {
    autoBucketModels = [];
  }
  const name = row && typeof row.plan_name === 'string' && row.plan_name.trim() ? row.plan_name.trim() : null;
  return { name, autoBucketModels };
}

/* ---------------------------------------------------------- pool sizes, derived */
function median(values) {
  const a = [...values].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Both pools together: what the plan covered, divided by the blended percent. Null while that is too coarse.
export function totalPoolCents(row) {
  const spend = num(row?.total_spend_cents);
  const pct = num(row?.pct_total);
  if (spend == null || spend <= 0 || pct == null || pct < MIN_PCT_FOR_SIZE) return null;
  return spend / (pct / 100);
}

// Two readings give a usable step only when no pool was full at either end (a full pool sends its
// spending to extra, which the covered spend no longer shows) and all three numbers exist.
function usableStep(a, b) {
  const ok = (r) => num(r.pct_auto) != null && num(r.pct_api) != null && num(r.total_spend_cents) != null && !isFull(r.pct_auto) && !isFull(r.pct_api);
  return ok(a) && ok(b);
}

/**
 * The size of both pools for every reading, from the readings themselves.
 *
 * With T the total pool (covered spend / blended percent, so exact), A and P the two percents and O the Other pool,
 *   spend = A * (T - O) / 100 + P * O / 100        so   dSpend - dA * T / 100 = O * (dP - dA) / 100
 * over every step where the two percents moved apart. The Cursor pool is T - O. A plan change shows as a jump
 * of T, which starts a new segment (and so does a new billing cycle); every reading of a segment gets the
 * segment's sizes, so the points before the first measurable step are put on the right basis afterwards.
 * A segment with no measurable step yet (or none at all) borrows the Other/total share of the nearest measured
 * segment: Cursor's plans scale both pools together. Without any measurement the sizes stay null and the screens
 * fall back to the percent alone.
 *
 * @param {object[]} rows snapshots in time order: cycle_start, pct_total, pct_auto, pct_api, total_spend_cents
 * @param {{seedShare?: number|null}} [opts] Other/total share known from before these rows (the previous cycle)
 * @returns {{total: number|null, cursor: number|null, other: number|null, segment: number, source: 'measured'|'scaled'|null}[]}
 */
export function derivePoolSizes(rows, { seedShare = null } = {}) {
  const segments = [];
  let cur = null;
  rows.forEach((row, i) => {
    const size = totalPoolCents(row);
    const cycle = row.cycle_start ?? null;
    const jump = cur && size != null && cur.ref != null && Math.abs(size - cur.ref) / cur.ref > BASIS_TOLERANCE;
    if (!cur || cycle !== cur.cycle || jump) {
      cur = { cycle, ref: null, from: i, to: i, sizes: [], total: null, other: null, source: null };
      segments.push(cur);
    }
    if (size != null) {
      if (cur.ref == null) cur.ref = size;
      cur.sizes.push(size);
    }
    cur.to = i;
  });

  for (const s of segments) {
    if (!s.sizes.length) continue;
    s.total = Math.round(median(s.sizes));
    let sumYD = 0;
    let den = 0;
    let spread = 0;
    for (let i = s.from + 1; i <= s.to; i += 1) {
      const a = rows[i - 1];
      const b = rows[i];
      if (!usableStep(a, b)) continue;
      const dA = b.pct_auto - a.pct_auto;
      const dP = b.pct_api - a.pct_api;
      const d = (dP - dA) / 100;
      const y = (b.total_spend_cents - a.total_spend_cents) - (dA * s.total) / 100;
      sumYD += y * d;
      den += d * d;
      spread += Math.abs(dP - dA);
    }
    if (den > 0 && spread >= MIN_SPREAD_POINTS) {
      const other = sumYD / den;
      if (other > 0 && other < s.total * 0.999) {
        s.other = Math.round(other);
        s.source = 'measured';
      }
    }
  }

  segments.forEach((s, k) => {
    if (s.total == null || s.other != null) return;
    let share = null;
    for (let j = k - 1; j >= 0 && share == null; j -= 1) if (segments[j].source === 'measured') share = segments[j].other / segments[j].total;
    for (let j = k + 1; j < segments.length && share == null; j += 1) if (segments[j].source === 'measured') share = segments[j].other / segments[j].total;
    if (share == null) share = seedShare;
    if (share != null && share > 0 && share < 1) {
      s.other = Math.round(s.total * share);
      s.source = 'scaled';
    }
  });

  const out = rows.map(() => ({ total: null, cursor: null, other: null, segment: -1, source: null }));
  segments.forEach((s, k) => {
    for (let i = s.from; i <= s.to; i += 1) {
      out[i] = {
        total: s.total,
        other: s.other,
        cursor: s.total != null && s.other != null ? s.total - s.other : null,
        segment: k,
        source: s.source,
      };
    }
  });
  return out;
}

// The Other/total share of a stored row, for seeding the next cycle. Null when the row has no sizes.
export function shareOf(row) {
  const c = num(row?.pool_cursor_cents);
  const o = num(row?.pool_other_cents);
  return c != null && o != null && c + o > 0 ? o / (c + o) : null;
}

/**
 * Where the stored pool size changed between two readings (a plan upgrade or downgrade).
 * @param {object[]} rows snapshots in time order with pool_cursor_cents / pool_other_cents
 * @returns {{at: number, from: {cursor: number, other: number, total: number}, to: {cursor: number, other: number, total: number}, factor: number}[]}
 */
export function basisChanges(rows) {
  const out = [];
  let prev = null;
  for (const r of rows) {
    const c = num(r.pool_cursor_cents);
    const o = num(r.pool_other_cents);
    if (c == null || o == null) continue;
    const cur = { cursor: c, other: o, total: c + o };
    if (prev && Math.abs(cur.total - prev.total) / prev.total > BASIS_TOLERANCE) {
      out.push({ at: r.taken_at, from: prev, to: cur, factor: cur.total / prev.total });
    }
    prev = cur;
  }
  return out;
}

/* ------------------------------------------------------------ one pool, now */
/**
 * One pool as the screens read it, from a snapshot row.
 * state: 'full' (the API says 100), 'open' (below 100) or 'unknown' (no percent: shown as — , never 0).
 * sizeCents / usedCents are estimates (null when the size cannot be derived): the screens fall back to the percent.
 */
export function poolReading(snap, which) {
  const pct = num(which === POOL.cursor ? snap?.pct_auto : snap?.pct_api);
  const size = num(which === POOL.cursor ? snap?.pool_cursor_cents : snap?.pool_other_cents);
  const sizeCents = size != null && size > 0 ? size : null;
  const shown = clampPct(pct);
  const full = isFull(pct);
  return {
    which,
    pct,
    pctShown: shown,
    full,
    state: pct == null ? 'unknown' : full ? 'full' : 'open',
    sizeCents,
    usedCents: shown != null && sizeCents != null ? (shown / 100) * sizeCents : null,
    leftCents: shown != null && sizeCents != null ? ((100 - shown) / 100) * sizeCents : null,
  };
}

// The blended included usage as money: both pool sizes together, or null when either is unknown.
export function blendedSizeCents(snap) {
  const c = num(snap?.pool_cursor_cents);
  const o = num(snap?.pool_other_cents);
  return c != null && o != null && c > 0 && o > 0 ? c + o : null;
}

/* ------------------------------------------------------------ full, and extra */
/**
 * Since when a pool is full: the first reading of the run of full readings that ends at the newest one.
 * `observed` is true when the reading before the run was below 100, so the moment of filling is known; false when
 * the pool was already full at the first stored reading (the real moment is earlier).
 * @param {object[]} rows snapshots in time order
 * @param {'pct_auto'|'pct_api'} field
 * @returns {{since: number, observed: boolean}|null} null when the newest reading is not full
 */
export function fullSince(rows, field) {
  let i = rows.length - 1;
  if (i < 0 || !isFull(rows[i][field])) return null;
  while (i > 0 && isFull(rows[i - 1][field])) i -= 1;
  const before = i > 0 ? num(rows[i - 1][field]) : null;
  return { since: rows[i].taken_at, observed: before != null };
}

// What an event bills as extra (on demand), summed per pool. `events` rows: { ts, model, kind, charged_cents }.
export function extraSince(events, which, since, autoBucketModels = []) {
  let cents = 0;
  for (const e of events) {
    if (e.ts < since || kindBucket(e.kind) !== 'extra') continue;
    if (poolOfModel(e.model, autoBucketModels) === which) cents += e.charged_cents || 0;
  }
  return cents;
}

/**
 * Requests and money per pool, split into plan-covered and extra, from event rows.
 * @returns {{cursor: Totals, other: Totals}} Totals = { requests, cents, coveredCents, extraCents, otherCents }
 */
export function poolTotals(events, autoBucketModels = []) {
  const blank = () => ({ requests: 0, cents: 0, coveredCents: 0, extraCents: 0, otherCents: 0 });
  const out = { cursor: blank(), other: blank() };
  const key = { covered: 'coveredCents', extra: 'extraCents', other: 'otherCents' };
  for (const e of events) {
    const t = out[poolOfModel(e.model, autoBucketModels)];
    t.requests += e.requests ?? 1;
    t.cents += e.charged_cents || 0;
    t[key[kindBucket(e.kind)]] += e.charged_cents || 0;
  }
  return out;
}

// The newest event: which model, which pool, and whether it billed as extra.
export function latestUse(events, autoBucketModels = []) {
  let best = null;
  for (const e of events) if (!best || e.ts > best.ts) best = e;
  if (!best) return null;
  return { ts: best.ts, model: best.model, pool: poolOfModel(best.model, autoBucketModels), extra: kindBucket(best.kind) === 'extra', cents: best.charged_cents ?? null };
}

/* ---------------------------------------------------------------- projection */
const HALF_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * Where one pool ends the cycle if the pace so far continues, and when it would be full. The pool's own percent is
 * already on the pool's current size, so a plan change in the middle of the cycle needs no correction.
 * Null while the cycle is too young, the pool is unknown, or the pool is already full (the extra spend tells the rest).
 * @returns {{pct: number, fullAt: number|null}|null}  fullAt: epoch ms, only when the pace reaches 100 before the cycle ends
 */
export function projectPool({ pct, cycleStart, cycleEnd, now }) {
  if (num(pct) == null || isFull(pct) || cycleStart == null || cycleEnd == null) return null;
  const elapsed = now - cycleStart;
  const total = cycleEnd - cycleStart;
  if (!(total > 0) || elapsed < HALF_DAY_MS) return null;
  const pace = pct / Math.min(elapsed, total);
  const end = pace * total;
  const fullAt = end >= 100 && pace > 0 ? cycleStart + 100 / pace : null;
  return { pct: end, fullAt: fullAt != null && fullAt > now ? fullAt : null };
}
