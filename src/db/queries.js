// Reads for the popup and the dashboard. Everything returns plain objects.
import { DAY_MS, startOfDay, reduceSeries } from '../shared/aggregate.js';
import { planFactsOf } from '../shared/pools.js';

export function latestSnapshot(db) {
  return db.get('SELECT * FROM snapshots ORDER BY taken_at DESC, id DESC LIMIT 1') || null;
}

// The readings of a cycle for the charts. Every step is kept (see reduceSeries), so the 5-minute lines show
// what happened instead of one point in every few hours (the old cut to 700 points hid steps after day 2).
export const SNAPSHOT_SERIES_KEYS = ['pct_total', 'pct_auto', 'pct_api', 'ondemand_used_cents', 'pooled_used_cents', 'hard_limit_cents', 'pool_cursor_cents', 'pool_other_cents'];
export function snapshotsInCycle(db, cycleStart, max = 5000) {
  const rows = db.all('SELECT * FROM snapshots WHERE cycle_start = ? ORDER BY taken_at, id', [cycleStart]);
  return reduceSeries(rows, SNAPSHOT_SERIES_KEYS, max);
}

export function eventsBetween(db, from, to) {
  return db.all('SELECT * FROM events WHERE ts >= ? AND ts < ? ORDER BY ts', [from, to]);
}

export function listCycles(db) {
  return db.all(
    `SELECT c.*,
       (SELECT COUNT(*) FROM events e WHERE e.ts >= c.cycle_start AND e.ts < COALESCE(c.cycle_end, 9e15)) AS event_count,
       (SELECT COALESCE(SUM(e.charged_cents), 0) FROM events e WHERE e.ts >= c.cycle_start AND e.ts < COALESCE(c.cycle_end, 9e15)) AS event_cents,
       (SELECT COUNT(*) FROM snapshots s WHERE s.cycle_start = c.cycle_start) AS snapshot_count
     FROM cycles c ORDER BY c.cycle_start DESC`,
  );
}

export function modelAggregates(db, cycleStart) {
  return db.all('SELECT * FROM model_aggregates WHERE cycle_start = ? ORDER BY total_cents DESC', [cycleStart]);
}

export function lastFetchPerEndpoint(db) {
  return db.all(
    `SELECT f.* FROM fetch_log f
     JOIN (SELECT endpoint, MAX(id) AS id FROM fetch_log GROUP BY endpoint) m ON m.id = f.id
     ORDER BY f.endpoint`,
  );
}

export function planHistory(db, limit = 20) {
  return db.all('SELECT * FROM plan_history ORDER BY id DESC LIMIT ?', [limit]);
}

export function limitsHistory(db, limit = 20) {
  return db.all('SELECT * FROM limits_history ORDER BY id DESC LIMIT ?', [limit]);
}

// Newest value of each free-form record: { legacy_usage: {...}, team_spend: {...}, pricing: {...} }
export function latestExtras(db) {
  const out = {};
  for (const row of db.all('SELECT e.kind, e.json, e.at FROM extras e JOIN (SELECT kind, MAX(id) AS id FROM extras GROUP BY kind) m ON m.id = e.id')) {
    try {
      out[row.kind] = { at: row.at, value: JSON.parse(row.json) };
    } catch {
      // a corrupt extra is skipped
    }
  }
  return out;
}

export function dailyAnalytics(db, from, to) {
  const days = db.all('SELECT * FROM daily_analytics WHERE date_ms >= ? AND date_ms < ? ORDER BY date_ms', [from, to]);
  const models = db.all('SELECT * FROM daily_model_usage WHERE date_ms >= ? AND date_ms < ? ORDER BY date_ms, count DESC', [from, to]);
  return { days, models };
}

export function tableCounts(db) {
  const out = {};
  for (const t of ['snapshots', 'events', 'fetch_log', 'cycles', 'model_aggregates', 'plan_history', 'limits_history', 'daily_analytics', 'extras']) {
    out[t] = db.get(`SELECT COUNT(*) AS n FROM ${t}`).n;
  }
  return out;
}

export function allModels(db) {
  return db.all('SELECT DISTINCT model FROM events ORDER BY model').map((r) => r.model);
}

// The newest plan facts: its name and the API's list of Auto-bucket models.
export function planFacts(db) {
  return planFactsOf(db.get('SELECT plan_name, extra_json FROM plan_history ORDER BY id DESC LIMIT 1'));
}

// Everything the popup shows, in one read. `pools` carries what poolsView() needs besides the newest reading:
// the cycle's readings (narrow rows: since when is a pool full, where did its size change), the cycle's extra
// events (the extra spend per pool), the newest event and the plan facts.
export function popupData(db, now) {
  const snap = latestSnapshot(db);
  if (!snap) return { snapshot: null, today: { cents: 0, requests: 0 }, pools: null };
  const today = db.get('SELECT COALESCE(SUM(charged_cents), 0) AS cents, COUNT(*) AS requests FROM events WHERE ts >= ? AND ts < ?', [startOfDay(now), startOfDay(now) + 2 * DAY_MS]);
  const rows = db.all(
    'SELECT taken_at, pct_auto, pct_api, pool_cursor_cents, pool_other_cents FROM snapshots WHERE cycle_start IS ? ORDER BY taken_at, id',
    [snap.cycle_start ?? null],
  );
  const extraEvents = snap.cycle_start == null
    ? []
    : db.all("SELECT ts, model, kind, charged_cents FROM events WHERE ts >= ? AND kind = 'USAGE_EVENT_KIND_USAGE_BASED'", [snap.cycle_start]);
  const latestEvent = db.get('SELECT ts, model, kind, charged_cents FROM events ORDER BY ts DESC LIMIT 1') || null;
  return {
    snapshot: snap,
    today: { cents: today.cents, requests: today.requests },
    pools: { rows, events: extraEvents, latestEvent, plan: planFacts(db) },
  };
}

// Everything the dashboard shows for one cycle (the newest when cycleStart is null).
export function dashboardData(db, cycleStart, now) {
  const common = {
    fetchLog: lastFetchPerEndpoint(db),
    planHistory: planHistory(db, 12),
    limitsHistory: limitsHistory(db, 12),
    extras: latestExtras(db),
    counts: tableCounts(db),
  };
  const cycles = listCycles(db);
  const cycle = cycles.find((c) => c.cycle_start === cycleStart) || cycles[0] || null;
  if (!cycle) return { empty: true, cycles, ...common };
  const start = cycle.cycle_start;
  const end = cycle.cycle_end ?? now + DAY_MS;
  const snapshots = snapshotsInCycle(db, start);
  return {
    empty: false,
    cycles,
    cycle,
    isCurrent: cycle.cycle_start === cycles[0].cycle_start,
    snapshots,
    latest: snapshots[snapshots.length - 1] || null,
    events: eventsBetween(db, start, end),
    aggregates: modelAggregates(db, start),
    daily: dailyAnalytics(db, startOfDay(start), end),
    models: allModels(db),
    ...common,
  };
}
