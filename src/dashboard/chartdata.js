// The points each time chart draws, built from the view model (view.js). The x domain of every
// line chart is v.range.domain, the whole billing cycle, and every bar chart has one slot per cycle
// day (v.slots); only the points depend on the data, never the axis.
import { DAY_MS, nextDay, startOfDay } from '../shared/cycle.js';
import { basisChanges, clampPct } from '../shared/pools.js';

// Cumulative line from the per-day rows: 0 at the cycle start, then the running total at the end of each
// day so far (the last one cut at `now`). `pick` names the cumulative field of a day row.
export function cumulativePoints(v, pick) {
  const horizon = Math.min(v.now, v.range.end);
  return [{ x: v.range.start, y: 0 }, ...v.days.map((d) => ({ x: Math.min(horizon, d.end), y: d[pick] }))];
}

// Cumulative spend, the plan-covered part, and the projection to the cycle end (current cycle, once 12 h old).
export function trendLines(v) {
  const [start, end] = v.range.domain;
  const horizon = Math.min(v.now, end);
  const total = cumulativePoints(v, 'cumulativeCents');
  const covered = cumulativePoints(v, 'cumulativeCoveredCents');
  const elapsed = horizon - start;
  let projection = null;
  if (v.isCurrent && elapsed > 12 * 60 * 60 * 1000 && end > horizon) {
    const last = total[total.length - 1].y;
    projection = [{ x: horizon, y: last }, { x: end, y: (last * (end - start)) / elapsed }];
  }
  return { total, covered, projection };
}

// Extra (on-demand) spend: cumulative sum of the usage-based events by day over the whole cycle.
export function extraLine(v) {
  return cumulativePoints(v, 'cumulativeExtraCents');
}

const HOUR_MS = 60 * 60 * 1000;

// The 5-minute trend: the two pools' percent and the extra spend of every stored reading from `from` on, each series
// without the readings that lack it (never drawn as 0). A line starts at `from` with the last reading before it, so
// today's chart begins at midnight instead of at the first reading of the day. The domain is the whole range (today, or
// the billing cycle); `since` is the time of the first reading when it comes noticeably later than the domain start
// (the chart then shades and labels what came before, as the other charts do). `marks` are the plan changes inside.
export function poolTrend(v, range) {
  const cycle = range === 'cycle';
  const dayStart = startOfDay(v.now);
  const domain = cycle ? v.range.domain : [dayStart, nextDay(dayStart)];
  const [from, to] = domain;
  const rows = v.snapshots.filter((s) => s.taken_at >= from && s.taken_at < to);
  const before = [...v.snapshots].reverse().find((s) => s.taken_at < from);
  const pick = (field, value) => {
    const pts = rows.filter((s) => s[field] != null).map((s) => ({ x: s.taken_at, y: value(s[field]) }));
    if (before && before[field] != null && (!pts.length || pts[0].x > from)) pts.unshift({ x: from, y: value(before[field]) });
    return pts;
  };
  const pct = (x) => clampPct(x);
  const cursor = pick('pct_auto', pct);
  const other = pick('pct_api', pct);
  const extra = pick('ondemand_used_cents', (c) => c);
  const firstReading = rows.length ? rows[0].taken_at : null;
  const slack = cycle ? DAY_MS / 2 : HOUR_MS;
  const since = firstReading != null && !before && firstReading > from + slack ? firstReading : null;
  const marks = basisChanges(v.snapshots).filter((c) => c.at >= from && c.at < to);
  return { domain, cursor, other, extra, since, marks, count: rows.length };
}

// The team pool: the used amount of every stored reading that has one, on the same since-install basis as
// the percent. A reading without the pool is left out, never drawn as 0. `limit` is the latest hard limit.
export function teamPoolLine(v) {
  const points = v.snapshots.filter((s) => s.pooled_used_cents != null).map((s) => ({ x: s.taken_at, y: s.pooled_used_cents }));
  const since = points.length && points[0].x > v.range.start + DAY_MS / 2 ? points[0].x : null;
  const withLimit = v.snapshots.filter((s) => s.hard_limit_cents != null);
  const limit = withLimit.length ? withLimit[withLimit.length - 1].hard_limit_cents : null;
  return { points, since, limit };
}
