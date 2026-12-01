// One collector run: fetch the usage endpoints, normalize, write one snapshot.
// A failure of one endpoint never blocks the others. If the session is signed
// out (or the very first call fails to connect) the run stops after that call:
// no retry storm, the 5-minute alarm simply tries again later.
import { ENDPOINTS, EVENT_PAGE_SIZE, MAX_EVENT_PAGES, FULL_SYNC_INTERVAL_MS, INCREMENTAL_OVERLAP_MS, EVENTS_BACKFILL_VERSION } from './endpoints.js';
import { ERROR_CLASS } from './client.js';
import {
  normalizeTeams, normalizePricing, normalizeSummary, normalizeCurrentPeriod, normalizeBillingCycle, normalizeHardLimit,
  normalizePlanInfo, normalizeStripe, normalizeLegacyUsage, normalizeTeamSpend, normalizeAggregates, normalizeEvents, normalizeUserAnalytics,
} from './normalize.js';
import {
  getMeta, setMeta, insertSnapshot, refreshPoolSizes, backfillPoolSizes, upsertCycle, setCycleAggregateTotals, logFetch, pruneFetchLog, syncEventWindow, insertEvents,
  replaceModelAggregates, addPlanHistory, addLimitsHistory, replaceDailyAnalytics, addExtra,
} from '../db/repo.js';

const CONCURRENCY = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
const USER_REFRESH_MS = DAY_MS;

async function pool(tasks, size) {
  let next = 0;
  const workers = Array.from({ length: Math.min(size, tasks.length) }, async () => {
    while (next < tasks.length) {
      const task = tasks[next];
      next += 1;
      await task();
    }
  });
  await Promise.all(workers);
}

// Merge the usage-summary and current-period views into one snapshot row.
export function buildSnapshotRow({ now, summary, period, hardLimit, cycle, team }) {
  const s = summary;
  const p = period;
  const cycleStart = p?.cycleStart ?? s?.cycleStart ?? cycle?.start ?? team?.billingCycleStart ?? null;
  const cycleEnd = p?.cycleEnd ?? s?.cycleEnd ?? cycle?.end ?? team?.billingCycleEnd ?? null;
  return {
    taken_at: now,
    cycle_start: cycleStart,
    cycle_end: cycleEnd,
    membership_type: s?.membershipType ?? team?.membershipType ?? null,
    limit_type: s?.limitType ?? p?.spendLimit.limitType ?? null,
    is_unlimited: s?.isUnlimited ?? null,
    pct_total: p?.plan.pctTotal ?? s?.plan.pctTotal ?? null,
    pct_auto: p?.plan.pctAuto ?? s?.plan.pctAuto ?? null,
    pct_api: p?.plan.pctApi ?? s?.plan.pctApi ?? null,
    plan_used_cents: s?.plan.usedCents ?? p?.plan.includedSpendCents ?? null,
    plan_limit_cents: s?.plan.limitCents ?? p?.plan.limitCents ?? null,
    plan_remaining_cents: s?.plan.remainingCents ?? null,
    plan_included_cents: s?.plan.includedCents ?? null,
    plan_bonus_cents: s?.plan.bonusCents ?? null,
    plan_total_cents: s?.plan.totalCents ?? null,
    total_spend_cents: p?.plan.totalSpendCents ?? s?.plan.totalCents ?? null,
    included_spend_cents: p?.plan.includedSpendCents ?? null,
    bonus_spend_cents: p?.plan.bonusSpendCents ?? null,
    ondemand_enabled: s?.onDemand.enabled ?? null,
    ondemand_used_cents: s?.onDemand.usedCents ?? null,
    ondemand_limit_cents: s?.onDemand.limitCents ?? null,
    ondemand_remaining_cents: s?.onDemand.remainingCents ?? null,
    team_ondemand_enabled: s?.teamOnDemand.enabled ?? null,
    team_ondemand_used_cents: s?.teamOnDemand.usedCents ?? null,
    team_ondemand_limit_cents: s?.teamOnDemand.limitCents ?? null,
    team_ondemand_remaining_cents: s?.teamOnDemand.remainingCents ?? null,
    pooled_used_cents: p?.spendLimit.pooledUsedCents ?? null,
    pooled_limit_cents: p?.spendLimit.pooledLimitCents ?? null,
    pooled_remaining_cents: p?.spendLimit.pooledRemainingCents ?? null,
    individual_used_cents: p?.spendLimit.individualUsedCents ?? null,
    hard_limit_cents: hardLimit?.hardLimitCents ?? null,
    display_message: p?.displayMessage ?? null,
    auto_message: s?.autoMessage ?? p?.autoMessage ?? null,
    named_message: s?.namedMessage ?? null,
    bonus_tooltip: p?.plan.bonusTooltip ?? null,
    display_threshold: p?.displayThreshold ?? null,
  };
}

/**
 * @param {object} o
 * @param {{request: Function}} o.client  src/collector/client.js
 * @param {import('../db/sqlite.js').Db} o.db
 * @param {number} o.now
 * @param {string} o.source  'alarm' | 'install' | 'startup' | 'manual' | 'test'
 * @param {(endpointId: string, json: unknown) => Promise<void>} [o.saveRaw]
 * @param {number} [o.minGapMs]  skip when the last snapshot is younger than this
 */
export async function runCollection({ client, db, now, source = 'alarm', saveRaw = async () => {}, minGapMs = 0 }) {
  const runId = `${now.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const results = {};
  const summary = { runId, source, startedAt: now, ok: false, signedOut: false, aborted: false, skipped: null, snapshotId: null, results, newEvents: 0 };

  const last = db.get('SELECT MAX(taken_at) AS t FROM snapshots');
  if (minGapMs > 0 && last && last.t != null && now - last.t < minGapMs && now >= last.t) {
    summary.skipped = 'too_soon';
    return summary;
  }

  function record(id, res, rows) {
    results[id] = { ok: !!res.ok, status: res.status ?? null, errorClass: res.errorClass ?? null, errorText: res.errorText ?? null, durationMs: res.durationMs ?? 0, rows };
    logFetch(db, { runId, at: now, endpoint: id, ok: res.ok, status: res.status, durationMs: res.durationMs, errorClass: res.errorClass, errorText: res.errorText, rows });
  }

  // fn returns { res, rows }; a throw inside fn means the data had an unexpected shape.
  async function attempt(spec, fn) {
    let res;
    let rows = 0;
    try {
      ({ res, rows = 0 } = await fn());
      if (res.ok) await saveRaw(spec.id, res.json).catch(() => {});
    } catch (err) {
      res = { ok: false, status: null, errorClass: ERROR_CLASS.parse, errorText: `unexpected data: ${String((err && err.message) || err).slice(0, 160)}`, durationMs: 0 };
    }
    record(spec.id, res, rows);
    return res;
  }

  const ctx = { teamId: null, userId: null, team: null, summary: null, period: null, cycle: null, monthlyCycle: null, hardLimit: null, planInfo: null, stripe: null };
  const cachedTeam = getMeta(db, 'team_id');
  ctx.teamId = cachedTeam == null ? null : Number(cachedTeam);
  const cachedUser = getMeta(db, 'user_id');
  ctx.userId = cachedUser == null ? null : Number(cachedUser);

  // 1. teams: the sign-in probe and the team id for everything else
  const teamsRes = await attempt(ENDPOINTS.teams, async () => {
    const res = await client.request(ENDPOINTS.teams, { body: { activeOnly: true } });
    if (!res.ok) return { res };
    const t = normalizeTeams(res.json);
    ctx.team = t.team;
    if (t.teamId != null) {
      ctx.teamId = t.teamId;
      db.tx(() => setMeta(db, 'team_id', t.teamId));
    }
    return { res, rows: t.teamId != null ? 1 : 0 };
  });
  if (!teamsRes.ok) {
    summary.signedOut = teamsRes.errorClass === ERROR_CLASS.unauthorized;
    const softFail = teamsRes.errorClass === ERROR_CLASS.parse || teamsRes.errorClass === ERROR_CLASS.client;
    if (summary.signedOut || !(softFail && ctx.teamId != null)) {
      summary.aborted = true;
      pruneFetchLog(db);
      return summary;
    }
  }

  // 2. the numeric user id (for events and legacy usage), refreshed daily
  const userCheckedAt = Number(getMeta(db, 'user_checked_at') || 0);
  if (ctx.userId == null || now - userCheckedAt > USER_REFRESH_MS) {
    await attempt(ENDPOINTS.pricing, async () => {
      const res = await client.request(ENDPOINTS.pricing, { body: {} });
      if (!res.ok) return { res };
      const p = normalizePricing(res.json);
      db.tx(() => {
        if (p && p.userId != null) {
          ctx.userId = p.userId;
          setMeta(db, 'user_id', p.userId);
          setMeta(db, 'user_checked_at', now);
        }
        if (p) addExtra(db, 'pricing', { isOnNewPricing: p.isOnNewPricing, hasAutoSpillover: p.hasAutoSpillover, hasTieredSelfServeTeamSpillover: p.hasTieredSelfServeTeamSpillover }, now);
      });
      return { res, rows: p ? 1 : 0 };
    });
  }

  const teamBody = ctx.teamId != null ? { teamId: ctx.teamId } : {};
  const teamQuery = ctx.teamId != null ? { teamId: ctx.teamId } : {};

  // 3. independent usage endpoints, a few at a time
  const stageA = [
    () => attempt(ENDPOINTS.summary, async () => {
      const res = await client.request(ENDPOINTS.summary, { query: teamQuery });
      if (!res.ok) return { res };
      ctx.summary = normalizeSummary(res.json);
      return { res, rows: ctx.summary ? 1 : 0 };
    }),
    () => attempt(ENDPOINTS.period, async () => {
      const res = await client.request(ENDPOINTS.period, { body: teamBody });
      if (!res.ok) return { res };
      ctx.period = normalizeCurrentPeriod(res.json);
      return { res, rows: ctx.period ? 1 : 0 };
    }),
    () => attempt(ENDPOINTS.cycle, async () => {
      const res = await client.request(ENDPOINTS.cycle, { body: teamBody });
      if (!res.ok) return { res };
      ctx.cycle = normalizeBillingCycle(res.json);
      return { res, rows: ctx.cycle ? 1 : 0 };
    }),
    () => attempt(ENDPOINTS.monthlyCycle, async () => {
      const res = await client.request(ENDPOINTS.monthlyCycle, { body: teamBody });
      if (!res.ok) return { res };
      ctx.monthlyCycle = normalizeBillingCycle(res.json);
      return { res, rows: ctx.monthlyCycle ? 1 : 0 };
    }),
    () => attempt(ENDPOINTS.hardLimit, async () => {
      const res = await client.request(ENDPOINTS.hardLimit, { body: teamBody });
      if (!res.ok) return { res };
      ctx.hardLimit = normalizeHardLimit(res.json);
      return { res, rows: ctx.hardLimit ? 1 : 0 };
    }),
    () => attempt(ENDPOINTS.planInfo, async () => {
      const res = await client.request(ENDPOINTS.planInfo, { body: {}, teamId: ctx.teamId });
      if (!res.ok) return { res };
      ctx.planInfo = normalizePlanInfo(res.json);
      return { res, rows: ctx.planInfo ? 1 : 0 };
    }),
    () => attempt(ENDPOINTS.stripe, async () => {
      const res = await client.request(ENDPOINTS.stripe, {});
      if (!res.ok) return { res };
      ctx.stripe = normalizeStripe(res.json);
      return { res, rows: ctx.stripe ? 1 : 0 };
    }),
    () => attempt(ENDPOINTS.legacyUsage, async () => {
      if (ctx.userId == null) return { res: { ok: false, status: null, errorClass: 'skipped', errorText: 'no user id yet', durationMs: 0 } };
      const res = await client.request(ENDPOINTS.legacyUsage, { query: { user: ctx.userId } });
      if (!res.ok) return { res };
      const legacy = normalizeLegacyUsage(res.json);
      if (legacy) db.tx(() => addExtra(db, 'legacy_usage', legacy, now));
      return { res, rows: legacy ? 1 : 0 };
    }),
  ];
  if (ctx.teamId != null) {
    stageA.push(
      () => attempt(ENDPOINTS.teamSpend, async () => {
        let res;
        let own = null;
        let teamLevel = null;
        for (let page = 1; page <= 3; page += 1) {
          res = await client.request(ENDPOINTS.teamSpend, { body: { teamId: ctx.teamId, page, pageSize: 50 } });
          if (!res.ok) return { res };
          const t = normalizeTeamSpend(res.json, ctx.userId);
          if (!t) break;
          teamLevel = t;
          own = t.own;
          if (own || !t.totalPages || page >= t.totalPages) break;
        }
        if (teamLevel) db.tx(() => addExtra(db, 'team_spend', teamLevel, now));
        return { res, rows: teamLevel ? 1 : 0 };
      }),
      () => attempt(ENDPOINTS.aggregates, async () => {
        const res = await client.request(ENDPOINTS.aggregates, { body: { teamId: ctx.teamId, useMonthlyBillingCycleStart: true } });
        if (!res.ok) return { res };
        const agg = normalizeAggregates(res.json);
        if (!agg || agg.cycleStart == null) return { res, rows: 0 };
        let rows = 0;
        db.tx(() => {
          rows = replaceModelAggregates(db, agg.cycleStart, agg.models, now);
          setCycleAggregateTotals(db, agg.cycleStart, agg.totals, now);
        });
        return { res, rows };
      }),
    );
  }
  await pool(stageA, CONCURRENCY);

  // 4. the snapshot, plan and limits
  const cycleGuess = ctx.period || ctx.summary || ctx.cycle || ctx.monthlyCycle
    ? {
        start: ctx.period?.cycleStart ?? ctx.summary?.cycleStart ?? ctx.cycle?.start ?? ctx.monthlyCycle?.start ?? null,
        end: ctx.period?.cycleEnd ?? ctx.summary?.cycleEnd ?? ctx.cycle?.end ?? ctx.monthlyCycle?.end ?? null,
      }
    : null;
  if (ctx.summary || ctx.period) {
    const row = buildSnapshotRow({ now, summary: ctx.summary, period: ctx.period, hardLimit: ctx.hardLimit, cycle: ctx.cycle || ctx.monthlyCycle, team: ctx.team });
    db.tx(() => {
      summary.snapshotId = insertSnapshot(db, row);
      backfillPoolSizes(db); // once, for the readings stored before this update
      refreshPoolSizes(db, row.cycle_start);
      upsertCycle(db, row);
      addLimitsHistory(db, {
        hardLimitCents: row.hard_limit_cents,
        planLimitCents: row.plan_limit_cents,
        ondemandLimitCents: row.ondemand_limit_cents,
        teamOndemandLimitCents: row.team_ondemand_limit_cents,
        pooledLimitCents: row.pooled_limit_cents,
      }, now);
    });
    summary.ok = true;
  }
  if (ctx.team || ctx.planInfo || ctx.stripe) {
    db.tx(() => addPlanHistory(db, {
      planName: ctx.planInfo?.planName ?? null,
      price: ctx.planInfo?.price ?? null,
      includedUsagePeriod: ctx.planInfo?.includedUsagePeriod ?? null,
      membershipType: ctx.stripe?.membershipType ?? ctx.summary?.membershipType ?? ctx.team?.membershipType ?? null,
      teamMembershipType: ctx.stripe?.teamMembershipType ?? null,
      subscriptionStatus: ctx.team?.subscriptionStatus ?? null,
      pricingStrategy: ctx.team?.pricingStrategy ?? null,
      seats: ctx.team?.seats ?? null,
      purchasedSeats: ctx.team?.purchasedSeats ?? null,
      requestQuotaPerSeat: ctx.team?.requestQuotaPerSeat ?? null,
      isYearly: ctx.stripe?.isYearlyPlan ?? null,
      lastPaymentFailed: ctx.stripe?.lastPaymentFailed ?? null,
      pendingCancellation: ctx.stripe?.pendingCancellationDate ?? null,
      customerBalanceCents: ctx.stripe?.customerBalanceCents ?? null,
      extra: {
        individualMembershipType: ctx.stripe?.individualMembershipType ?? null,
        isTeamMember: ctx.stripe?.isTeamMember ?? null,
        isOnBillableAuto: ctx.stripe?.isOnBillableAuto ?? null,
        isOnStudentPlan: ctx.stripe?.isOnStudentPlan ?? null,
        trialEligible: ctx.stripe?.trialEligible ?? null,
        trialLengthDays: ctx.stripe?.trialLengthDays ?? null,
        hasBilling: ctx.team?.hasBilling ?? null,
        selfServeTieredPricingEnabled: ctx.team?.selfServeTieredPricingEnabled ?? null,
        autoBucketModels: ctx.period?.autoBucketModels ?? [],
      },
    }, now));
  }
  // Two core endpoints both unauthorized: the session is gone even though teams answered.
  summary.signedOut = !summary.ok
    && results.summary && results.period
    && results.summary.errorClass === ERROR_CLASS.unauthorized
    && results.period.errorClass === ERROR_CLASS.unauthorized;

  // 5. events and per-day analytics for the cycle
  const cycleStart = cycleGuess?.start ?? now - 31 * DAY_MS;
  const cycleEnd = cycleGuess?.end ?? now + DAY_MS;
  const to = Math.max(cycleEnd, now);
  await pool([
    () => attempt(ENDPOINTS.events, async () => {
      const fullKey = `events_full_sync_${cycleStart}`;
      // The cycle is read from its start, with paging until complete, on the first run after install, at
      // least every 6 h, and once after an update that raised EVENTS_BACKFILL_VERSION. Until a complete read
      // has set the flag the next run tries again, so a failed or cut-off backfill is never forgotten.
      const backfillKey = `events_backfill_v${EVENTS_BACKFILL_VERSION}_${cycleStart}`;
      const lastFull = Number(getMeta(db, fullKey) || 0);
      const newest = db.get('SELECT MAX(ts) AS t FROM events WHERE ts >= ?', [cycleStart]);
      const needFull = !lastFull || now - lastFull > FULL_SYNC_INTERVAL_MS || !newest || newest.t == null || !getMeta(db, backfillKey);
      const from = needFull ? cycleStart : Math.max(cycleStart, newest.t - INCREMENTAL_OVERLAP_MS);
      const all = [];
      let total = null;
      let res;
      let complete = false;
      let durationMs = 0;
      for (let page = 1; page <= MAX_EVENT_PAGES; page += 1) {
        const body = { teamId: ctx.teamId ?? undefined, startDate: String(from), endDate: String(to), page, pageSize: EVENT_PAGE_SIZE };
        if (ctx.userId != null) body.userId = ctx.userId;
        res = await client.request(ENDPOINTS.events, { body });
        durationMs += res.durationMs;
        if (!res.ok) return { res: { ...res, durationMs } };
        const norm = await normalizeEvents(res.json);
        if (!norm) throw new Error('events response is not an object');
        for (const e of norm.events) {
          const mine = ctx.userId == null || e.owningUser == null || e.owningUser === ctx.userId;
          const inCycle = e.ts >= cycleStart && (cycleGuess?.end == null || e.ts < cycleGuess.end);
          if (mine && inCycle) all.push(e);
        }
        if (norm.total != null) total = norm.total;
        if (norm.count < EVENT_PAGE_SIZE || (total != null && page * EVENT_PAGE_SIZE >= total)) {
          complete = true;
          break;
        }
      }
      const before = db.get('SELECT COUNT(*) AS n FROM events').n;
      db.tx(() => {
        if (complete) syncEventWindow(db, all, from, to);
        else insertEvents(db, all);
        if (complete && needFull) {
          setMeta(db, fullKey, now);
          setMeta(db, backfillKey, now);
        }
      });
      summary.newEvents = db.get('SELECT COUNT(*) AS n FROM events').n - before;
      return { res: { ...res, durationMs }, rows: all.length };
    }),
    () => attempt(ENDPOINTS.userAnalytics, async () => {
      const body = { startDate: String(cycleStart), endDate: String(now), userId: 0 };
      if (ctx.teamId != null) body.teamId = ctx.teamId;
      const res = await client.request(ENDPOINTS.userAnalytics, { body });
      if (!res.ok) return { res };
      const a = normalizeUserAnalytics(res.json);
      let rows = 0;
      if (a) db.tx(() => { rows = replaceDailyAnalytics(db, a.days, now); });
      return { res, rows };
    }),
  ], CONCURRENCY);

  pruneFetchLog(db);
  return summary;
}
