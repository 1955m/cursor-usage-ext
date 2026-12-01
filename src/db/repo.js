// All writes to the database. Pure SQL over a Db; the collector calls these
// inside db.tx(). Reads for the UI live in queries.js.
import { derivePoolSizes, shareOf } from '../shared/pools.js';

export function getMeta(db, key) {
  const row = db.get('SELECT value FROM meta WHERE key = ?', [key]);
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value == null ? null : String(value)]);
}

// Stable JSON text (sorted keys) used to detect "nothing changed".
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(',')}}`;
}

const SNAPSHOT_COLUMNS = [
  'taken_at', 'cycle_start', 'cycle_end', 'membership_type', 'limit_type', 'is_unlimited',
  'pct_total', 'pct_auto', 'pct_api',
  'plan_used_cents', 'plan_limit_cents', 'plan_remaining_cents', 'plan_included_cents', 'plan_bonus_cents', 'plan_total_cents',
  'total_spend_cents', 'included_spend_cents', 'bonus_spend_cents',
  'ondemand_enabled', 'ondemand_used_cents', 'ondemand_limit_cents', 'ondemand_remaining_cents',
  'team_ondemand_enabled', 'team_ondemand_used_cents', 'team_ondemand_limit_cents', 'team_ondemand_remaining_cents',
  'pooled_used_cents', 'pooled_limit_cents', 'pooled_remaining_cents', 'individual_used_cents',
  'hard_limit_cents', 'display_message', 'auto_message', 'named_message', 'bonus_tooltip', 'display_threshold',
  'pool_cursor_cents', 'pool_other_cents',
];

export function insertSnapshot(db, row) {
  const cols = SNAPSHOT_COLUMNS;
  db.run(
    `INSERT INTO snapshots (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    cols.map((c) => (row[c] === undefined ? null : row[c])),
  );
  return db.get('SELECT last_insert_rowid() AS id').id;
}

// Derive the pool sizes of every reading of one billing cycle (src/shared/pools.js) and store the ones that
// changed. Run after each new reading: the first measurable step of a segment also corrects the readings before it.
// The share of the previous cycle seeds a cycle that has no measurable step yet. Returns the number of rows updated.
export function refreshPoolSizes(db, cycleStart) {
  const rows = db.all(
    `SELECT id, taken_at, cycle_start, pct_total, pct_auto, pct_api, total_spend_cents, pool_cursor_cents, pool_other_cents
     FROM snapshots WHERE cycle_start IS ? ORDER BY taken_at, id`,
    [cycleStart ?? null],
  );
  if (!rows.length) return 0;
  const before = db.get(
    'SELECT pool_cursor_cents, pool_other_cents FROM snapshots WHERE taken_at < ? AND pool_cursor_cents IS NOT NULL AND pool_other_cents IS NOT NULL ORDER BY taken_at DESC, id DESC LIMIT 1',
    [rows[0].taken_at],
  );
  const sizes = derivePoolSizes(rows, { seedShare: shareOf(before) });
  let changed = 0;
  rows.forEach((r, i) => {
    const s = sizes[i];
    if (s.cursor === r.pool_cursor_cents && s.other === r.pool_other_cents) return;
    db.run('UPDATE snapshots SET pool_cursor_cents = ?, pool_other_cents = ? WHERE id = ?', [s.cursor, s.other, r.id]);
    changed += 1;
  });
  return changed;
}

// Once, after the update that added the pool sizes: every cycle already in the database, oldest first.
export const POOL_BACKFILL_KEY = 'pool_sizes_backfill_v1';
export function backfillPoolSizes(db) {
  if (getMeta(db, POOL_BACKFILL_KEY) != null) return 0;
  let changed = 0;
  for (const { cycle_start: start } of db.all('SELECT DISTINCT cycle_start FROM snapshots ORDER BY cycle_start')) changed += refreshPoolSizes(db, start);
  setMeta(db, POOL_BACKFILL_KEY, Date.now());
  return changed;
}

export function upsertCycle(db, snap) {
  if (snap.cycle_start == null) return;
  db.run(
    `INSERT INTO cycles (cycle_start, cycle_end, first_seen, last_seen, last_pct_total, last_total_spend_cents, last_plan_limit_cents, last_ondemand_used_cents)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(cycle_start) DO UPDATE SET
       cycle_end = COALESCE(excluded.cycle_end, cycles.cycle_end),
       last_seen = excluded.last_seen,
       last_pct_total = COALESCE(excluded.last_pct_total, cycles.last_pct_total),
       last_total_spend_cents = COALESCE(excluded.last_total_spend_cents, cycles.last_total_spend_cents),
       last_plan_limit_cents = COALESCE(excluded.last_plan_limit_cents, cycles.last_plan_limit_cents),
       last_ondemand_used_cents = COALESCE(excluded.last_ondemand_used_cents, cycles.last_ondemand_used_cents)`,
    [snap.cycle_start, snap.cycle_end ?? null, snap.taken_at, snap.taken_at, snap.pct_total ?? null, snap.total_spend_cents ?? null, snap.plan_limit_cents ?? null, snap.ondemand_used_cents ?? null],
  );
}

export function setCycleAggregateTotals(db, cycleStart, totals, now) {
  db.run(
    `INSERT INTO cycles (cycle_start, first_seen, last_seen, agg_total_cents, agg_input_tokens, agg_output_tokens, agg_cache_read_tokens, agg_cache_write_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(cycle_start) DO UPDATE SET
       agg_total_cents = excluded.agg_total_cents, agg_input_tokens = excluded.agg_input_tokens,
       agg_output_tokens = excluded.agg_output_tokens, agg_cache_read_tokens = excluded.agg_cache_read_tokens,
       agg_cache_write_tokens = excluded.agg_cache_write_tokens`,
    [cycleStart, now, now, totals.costCents, totals.inputTokens, totals.outputTokens, totals.cacheReadTokens, totals.cacheWriteTokens],
  );
}

export function logFetch(db, entry) {
  db.run(
    'INSERT INTO fetch_log (run_id, at, endpoint, ok, http_status, duration_ms, error_class, error_text, rows_stored) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [entry.runId ?? null, entry.at, entry.endpoint, entry.ok ? 1 : 0, entry.status ?? null, entry.durationMs ?? null, entry.errorClass ?? null, entry.errorText ?? null, entry.rows ?? 0],
  );
}

export function pruneFetchLog(db, keep = 800) {
  db.run('DELETE FROM fetch_log WHERE id <= (SELECT COALESCE(MAX(id), 0) FROM fetch_log) - ?', [keep]);
}

const EVENT_COLUMNS = [
  'key', 'ts', 'model', 'kind', 'charged_cents', 'token_fee_cents', 'token_cost_cents', 'request_cost',
  'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens',
  'is_chargeable', 'is_headless', 'is_token_based', 'is_cloud_agent', 'is_service_account', 'cost_label', 'convo_hash',
];

// Store events; duplicates (same key) are ignored. Returns the number of new rows.
export function insertEvents(db, events) {
  let added = 0;
  const sql = `INSERT OR IGNORE INTO events (${EVENT_COLUMNS.join(', ')}) VALUES (${EVENT_COLUMNS.map(() => '?').join(', ')})`;
  for (const e of events) {
    added += db.run(sql, [
      e.key, e.ts, e.model, e.kind, e.chargedCents, e.tokenFeeCents, e.tokenCostCents, e.requestCost,
      e.inputTokens, e.outputTokens, e.cacheReadTokens, e.cacheWriteTokens,
      e.isChargeable, e.isHeadless, e.isTokenBased, e.isCloudAgent, e.isServiceAccount, e.costLabel, e.convoHash,
    ]);
  }
  return added;
}

// Mirror a fully fetched window: drop what we hold in [from, to] and store what
// the server returned, so revised or removed events never leave stale rows.
// An empty answer never deletes anything.
export function syncEventWindow(db, events, from, to) {
  if (events.length > 0) db.run('DELETE FROM events WHERE ts >= ? AND ts <= ?', [from, to]);
  return insertEvents(db, events);
}

export function replaceModelAggregates(db, cycleStart, models, now) {
  db.run('DELETE FROM model_aggregates WHERE cycle_start = ?', [cycleStart]);
  for (const m of models) {
    db.run(
      `INSERT INTO model_aggregates (cycle_start, model_intent, tier, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_cents, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [cycleStart, m.model, m.tier, m.inputTokens, m.outputTokens, m.cacheReadTokens, m.cacheWriteTokens, m.totalCents, now],
    );
  }
  return models.length;
}

export function addPlanHistory(db, plan, now) {
  const { extra, ...columns } = plan;
  const sig = stableStringify(plan);
  const last = db.get('SELECT sig FROM plan_history ORDER BY id DESC LIMIT 1');
  if (last && last.sig === sig) return 0;
  db.run(
    `INSERT INTO plan_history (at, sig, plan_name, price, included_usage_period, membership_type, team_membership_type, subscription_status,
       pricing_strategy, seats, purchased_seats, request_quota_per_seat, is_yearly, last_payment_failed, pending_cancellation, customer_balance_cents, extra_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      now, sig, columns.planName ?? null, columns.price ?? null, columns.includedUsagePeriod ?? null, columns.membershipType ?? null,
      columns.teamMembershipType ?? null, columns.subscriptionStatus ?? null, columns.pricingStrategy ?? null, columns.seats ?? null,
      columns.purchasedSeats ?? null, columns.requestQuotaPerSeat ?? null, columns.isYearly ?? null, columns.lastPaymentFailed ?? null,
      columns.pendingCancellation ?? null, columns.customerBalanceCents ?? null, extra ? JSON.stringify(extra) : null,
    ],
  );
  return 1;
}

export function addLimitsHistory(db, limits, now) {
  const sig = stableStringify(limits);
  const last = db.get('SELECT sig FROM limits_history ORDER BY id DESC LIMIT 1');
  if (last && last.sig === sig) return 0;
  db.run(
    `INSERT INTO limits_history (at, sig, hard_limit_cents, plan_limit_cents, ondemand_limit_cents, team_ondemand_limit_cents, pooled_limit_cents)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [now, sig, limits.hardLimitCents ?? null, limits.planLimitCents ?? null, limits.ondemandLimitCents ?? null, limits.teamOndemandLimitCents ?? null, limits.pooledLimitCents ?? null],
  );
  return 1;
}

export function replaceDailyAnalytics(db, days, now) {
  let rows = 0;
  for (const d of days) {
    db.run(
      `INSERT INTO daily_analytics (date_ms, agent_requests, subscription_included_reqs, usage_based_reqs, lines_added, lines_deleted,
         accepted_lines_added, accepted_lines_deleted, total_accepts, total_applies, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(date_ms) DO UPDATE SET agent_requests = excluded.agent_requests, subscription_included_reqs = excluded.subscription_included_reqs,
         usage_based_reqs = excluded.usage_based_reqs, lines_added = excluded.lines_added, lines_deleted = excluded.lines_deleted,
         accepted_lines_added = excluded.accepted_lines_added, accepted_lines_deleted = excluded.accepted_lines_deleted,
         total_accepts = excluded.total_accepts, total_applies = excluded.total_applies, updated_at = excluded.updated_at`,
      [d.dateMs, d.agentRequests, d.subscriptionIncludedReqs, d.usageBasedReqs, d.linesAdded, d.linesDeleted, d.acceptedLinesAdded, d.acceptedLinesDeleted, d.totalAccepts, d.totalApplies, now],
    );
    db.run('DELETE FROM daily_model_usage WHERE date_ms = ?', [d.dateMs]);
    for (const m of d.models) db.run('INSERT OR REPLACE INTO daily_model_usage (date_ms, model, count) VALUES (?, ?, ?)', [d.dateMs, m.model, m.count]);
    rows += 1;
  }
  return rows;
}

// Keep the newest value of a free-form record; a row is added only on change.
export function addExtra(db, kind, value, now) {
  const sig = stableStringify(value);
  const last = db.get('SELECT sig FROM extras WHERE kind = ? ORDER BY id DESC LIMIT 1', [kind]);
  if (last && last.sig === sig) return 0;
  db.run('INSERT INTO extras (at, kind, sig, json) VALUES (?, ?, ?, ?)', [now, kind, sig, JSON.stringify(value)]);
  return 1;
}
