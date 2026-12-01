// Pure aggregation over rows read from the database: no I/O, no DOM.
// Days are local calendar days of the browser.

import { DAY_MS, cycleRange, dayKey, nextDay, startOfDay } from './cycle.js';

export { DAY_MS, dayKey, nextDay, startOfDay };

export function daysLeft(cycleEnd, now) {
  if (cycleEnd == null) return null;
  return Math.max(0, Math.ceil((cycleEnd - now) / DAY_MS));
}

// Percent at the end of the cycle if the pace so far continues. Null while the
// cycle is too young (< 12 h) for a pace to mean anything.
export function projectPercent({ pct, cycleStart, cycleEnd, now }) {
  if (pct == null || cycleStart == null || cycleEnd == null) return null;
  const elapsed = now - cycleStart;
  const total = cycleEnd - cycleStart;
  if (!(total > 0) || elapsed < 12 * 60 * 60 * 1000) return null;
  return (pct * total) / Math.min(elapsed, total);
}

export function todayTotals(events, now) {
  const { cents, requests } = todayBreakdown(events, now);
  return { cents, requests };
}

// What an event's cost counts against. The service labels events
// USAGE_EVENT_KIND_INCLUDED_IN_* when the plan (included allowance plus bonus)
// covers them and USAGE_EVENT_KIND_USAGE_BASED when they are billed on demand
// (the "extra" spend). Any other kind is its own bucket, never folded away.
export function kindBucket(kind) {
  if (typeof kind === 'string' && kind.startsWith('USAGE_EVENT_KIND_INCLUDED_IN')) return 'covered';
  if (kind === 'USAGE_EVENT_KIND_USAGE_BASED') return 'extra';
  return 'other';
}

const bucketKey = { covered: 'coveredCents', extra: 'extraCents', other: 'otherCents' };

// todayTotals with the same split as the daily rows (same events, same window).
export function todayBreakdown(events, now) {
  const from = startOfDay(now);
  const out = { cents: 0, coveredCents: 0, extraCents: 0, otherCents: 0, requests: 0 };
  for (const e of events) {
    if (e.ts >= from && e.ts <= now + DAY_MS) {
      out.cents += e.charged_cents;
      out.requests += 1;
      out[bucketKey[kindBucket(e.kind)]] += e.charged_cents;
    }
  }
  return out;
}

// Per local day and model: the same sums as modelShares, restricted to the day keys in `dayKeys`.
// Rows come in first-seen order; callers sort.
export function dailyModelBreakdown(events, dayKeys) {
  const by = new Map();
  for (const e of events) {
    const key = dayKey(e.ts);
    if (!dayKeys.has(key)) continue;
    const id = `${key}\n${e.model}`;
    let r = by.get(id);
    if (!r) {
      r = { key, model: e.model, requests: 0, cents: 0, coveredCents: 0, extraCents: 0, otherCents: 0 };
      by.set(id, r);
    }
    r.requests += 1;
    r.cents += e.charged_cents;
    r[bucketKey[kindBucket(e.kind)]] += e.charged_cents;
  }
  return [...by.values()];
}

// One row per local day of the cycle, zero-filled. By default only the days up to
// now (what tables and totals use); `all` also returns the days still to come
// (`future: true`, empty), so a chart can give them a slot.
export function dailyBreakdown(events, { cycleStart, cycleEnd, now }, { all = false } = {}) {
  const range = cycleRange({ cycleStart, cycleEnd, now });
  const days = [];
  const index = new Map();
  for (const slot of range.days) {
    if (slot.future && !all) continue;
    const row = {
      key: slot.key, ts: slot.ts, end: slot.end, future: slot.future, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      cents: 0, coveredCents: 0, extraCents: 0, otherCents: 0, cumulativeCents: 0, cumulativeCoveredCents: 0, cumulativeExtraCents: 0,
    };
    index.set(row.key, row);
    days.push(row);
  }
  for (const e of events) {
    const row = index.get(dayKey(e.ts));
    if (!row) continue;
    row.requests += 1;
    row.inputTokens += e.input_tokens || 0;
    row.outputTokens += e.output_tokens || 0;
    row.cacheReadTokens += e.cache_read_tokens || 0;
    row.cacheWriteTokens += e.cache_write_tokens || 0;
    row.cents += e.charged_cents;
    row[bucketKey[kindBucket(e.kind)]] += e.charged_cents;
  }
  let cum = 0;
  let cumCovered = 0;
  let cumExtra = 0;
  for (const row of days) {
    cum += row.cents;
    cumCovered += row.coveredCents;
    cumExtra += row.extraCents;
    row.cumulativeCents = cum;
    row.cumulativeCoveredCents = cumCovered;
    row.cumulativeExtraCents = cumExtra;
  }
  return days;
}

// The API's on-demand total against the sum of the usage-based events. Null when they
// agree to within rounding (the API rounds to whole cents), otherwise both and the difference.
export function extraCheck(apiCents, eventCents) {
  if (apiCents == null) return null;
  const diff = apiCents - eventCents;
  return Math.abs(diff) > 1 ? { api: apiCents, events: eventCents, diff } : null;
}

export function modelShares(events) {
  const by = new Map();
  let total = 0;
  for (const e of events) {
    let m = by.get(e.model);
    if (!m) {
      m = { model: e.model, requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cents: 0, coveredCents: 0, extraCents: 0, otherCents: 0 };
      by.set(e.model, m);
    }
    m.requests += 1;
    m.inputTokens += e.input_tokens || 0;
    m.outputTokens += e.output_tokens || 0;
    m.cacheReadTokens += e.cache_read_tokens || 0;
    m.cacheWriteTokens += e.cache_write_tokens || 0;
    m.cents += e.charged_cents;
    m[bucketKey[kindBucket(e.kind)]] += e.charged_cents;
    total += e.charged_cents;
  }
  return [...by.values()]
    .sort((a, b) => b.cents - a.cents || b.requests - a.requests)
    .map((m) => ({ ...m, share: total > 0 ? m.cents / total : 0 }));
}

// Stacked-bar input: per day, cents per model for the top `topN` models; the rest is "other".
export function dailyByModel(events, days, topN = 6) {
  const shares = modelShares(events);
  const top = shares.slice(0, topN).map((m) => m.model);
  const series = [...top];
  const hasOther = shares.length > topN;
  if (hasOther) series.push(null); // null = other
  const index = new Map(days.map((d, i) => [d.key, i]));
  const values = days.map(() => series.map(() => 0));
  for (const e of events) {
    const i = index.get(dayKey(e.ts));
    if (i === undefined) continue;
    const topIdx = top.indexOf(e.model);
    values[i][topIdx >= 0 ? topIdx : series.length - 1] += e.charged_cents;
  }
  return { series, values };
}

// Stacked-bar input for one day: cents per local hour for the day's top `topN` models; the rest is "other" (null).
// `hours` has 24 slots, the hours still to come marked `future`. Rows come with their own model order (by spend).
export function hourlyByModel(events, dayStart, now, topN = 6) {
  const dayEnd = nextDay(dayStart);
  const todays = events.filter((e) => e.ts >= dayStart && e.ts < dayEnd);
  const shares = modelShares(todays);
  const top = shares.slice(0, topN).map((m) => m.model);
  const series = [...top];
  if (shares.length > topN) series.push(null);
  const hours = Array.from({ length: 24 }, (_, i) => {
    const d = new Date(dayStart);
    d.setHours(i, 0, 0, 0);
    return { hour: i, ts: d.getTime(), future: d.getTime() > now, requests: 0, cents: 0 };
  });
  const values = hours.map(() => series.map(() => 0));
  for (const e of todays) {
    const i = new Date(e.ts).getHours();
    const topIdx = top.indexOf(e.model);
    values[i][topIdx >= 0 ? topIdx : series.length - 1] += e.charged_cents;
    hours[i].requests += 1;
    hours[i].cents += e.charged_cents;
  }
  return { series, values, hours, shares };
}

// Keep at most `max` points, always the first and the last.
export function downsample(rows, max) {
  if (rows.length <= max) return rows;
  const out = [];
  const step = (rows.length - 1) / (max - 1);
  for (let i = 0; i < max; i += 1) out.push(rows[Math.round(i * step)]);
  return out;
}

// A reading series for a chart without losing a step. Up to `max` readings (about 17 days of 5-minute
// readings) are all kept. A longer series keeps the readings where one of `keys` changes together with the one
// before it (a step keeps its shape) and the first and the last: a flat stretch of readings is drawn as a
// straight line anyway, so only its two ends stay. Only a series with more than `max` such points falls back
// to an even thinning.
export function reduceSeries(rows, keys, max = 5000) {
  const cap = Math.max(2, max);
  if (rows.length <= cap) return rows;
  const keep = new Uint8Array(rows.length);
  keep[0] = 1;
  keep[rows.length - 1] = 1;
  for (let i = 1; i < rows.length; i += 1) {
    for (const k of keys) {
      if (rows[i][k] !== rows[i - 1][k]) {
        keep[i] = 1;
        keep[i - 1] = 1;
        break;
      }
    }
  }
  const out = rows.filter((_, i) => keep[i]);
  return out.length > cap ? downsample(out, cap) : out;
}

export function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
}
