// Turn raw API JSON into flat records. Pure functions, no I/O: every field the
// collector reads is named here, nowhere else. Anything missing becomes null.
import { toCents, toNumber } from './units.js';
import { shortHash } from '../shared/hash.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : null);
const bool = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : null);
const int = (v) => {
  const n = toNumber(v);
  return n === null ? null : Math.round(n);
};

// epoch-ms as number or text, or an ISO date string -> epoch ms
export function toMs(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || v === '') return null;
  if (/^\d+$/.test(v)) return Number(v);
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

export function normalizeTeams(json) {
  const list = isObj(json) && Array.isArray(json.teams) ? json.teams : [];
  const team = list.find((t) => isObj(t) && t.subscriptionStatus === 'active') || list.find(isObj);
  if (!team) return { teamId: null, team: null };
  return {
    teamId: int(team.id),
    team: {
      membershipType: str(team.membershipType),
      subscriptionStatus: str(team.subscriptionStatus),
      pricingStrategy: str(team.pricingStrategy),
      seats: int(team.seats),
      purchasedSeats: int(team.purchasedSeats),
      requestQuotaPerSeat: int(team.requestQuotaPerSeat),
      billingCycleStart: toMs(team.billingCycleStart),
      billingCycleEnd: toMs(team.billingCycleEnd),
      hasBilling: bool(team.hasBilling),
      selfServeTieredPricingEnabled: bool(team.selfServeTieredPricingEnabled),
    },
  };
}

// is-on-new-pricing carries the numeric id of the signed-in dashboard user,
// which the events endpoint wants; nothing else personal.
export function normalizePricing(json) {
  if (!isObj(json)) return null;
  return {
    userId: int(json.dashboardUserId),
    isOnNewPricing: bool(json.isOnNewPricing),
    hasAutoSpillover: bool(json.hasAutoSpillover),
    hasTieredSelfServeTeamSpillover: bool(json.hasTieredSelfServeTeamSpillover),
  };
}

export function normalizeSummary(json) {
  if (!isObj(json)) return null;
  const plan = isObj(json.individualUsage) && isObj(json.individualUsage.plan) ? json.individualUsage.plan : {};
  const breakdown = isObj(plan.breakdown) ? plan.breakdown : {};
  const od = isObj(json.individualUsage) && isObj(json.individualUsage.onDemand) ? json.individualUsage.onDemand : {};
  const tod = isObj(json.teamUsage) && isObj(json.teamUsage.onDemand) ? json.teamUsage.onDemand : {};
  const c = (v) => toCents(v, 'usageSummary');
  return {
    cycleStart: toMs(json.billingCycleStart),
    cycleEnd: toMs(json.billingCycleEnd),
    membershipType: str(json.membershipType),
    limitType: str(json.limitType),
    isUnlimited: bool(json.isUnlimited),
    autoMessage: str(json.autoModelSelectedDisplayMessage),
    namedMessage: str(json.namedModelSelectedDisplayMessage),
    plan: {
      enabled: bool(plan.enabled),
      pctTotal: toNumber(plan.totalPercentUsed),
      pctAuto: toNumber(plan.autoPercentUsed),
      pctApi: toNumber(plan.apiPercentUsed),
      usedCents: c(plan.used),
      limitCents: c(plan.limit),
      remainingCents: c(plan.remaining),
      includedCents: c(breakdown.included),
      bonusCents: c(breakdown.bonus),
      totalCents: c(breakdown.total),
    },
    onDemand: {
      enabled: bool(od.enabled),
      usedCents: c(od.used),
      limitCents: c(od.limit),
      remainingCents: c(od.remaining),
    },
    teamOnDemand: {
      enabled: bool(tod.enabled),
      usedCents: c(tod.used),
      limitCents: c(tod.limit),
      remainingCents: c(tod.remaining),
    },
  };
}

export function normalizeCurrentPeriod(json) {
  if (!isObj(json)) return null;
  const p = isObj(json.planUsage) ? json.planUsage : {};
  const s = isObj(json.spendLimitUsage) ? json.spendLimitUsage : {};
  const c = (v) => toCents(v, 'currentPeriod');
  return {
    cycleStart: toMs(json.billingCycleStart),
    cycleEnd: toMs(json.billingCycleEnd),
    enabled: bool(json.enabled),
    displayMessage: str(json.displayMessage),
    autoMessage: str(json.autoModelSelectedDisplayMessage),
    displayThreshold: toNumber(json.displayThreshold),
    autoBucketModels: Array.isArray(json.autoBucketModels) ? json.autoBucketModels.filter((m) => typeof m === 'string') : [],
    plan: {
      pctTotal: toNumber(p.totalPercentUsed),
      pctAuto: toNumber(p.autoPercentUsed),
      pctApi: toNumber(p.apiPercentUsed),
      limitCents: c(p.limit),
      includedSpendCents: c(p.includedSpend),
      bonusSpendCents: c(p.bonusSpend),
      totalSpendCents: c(p.totalSpend),
      remainingBonus: bool(p.remainingBonus),
      bonusTooltip: str(p.bonusTooltip),
    },
    spendLimit: {
      limitType: str(s.limitType),
      individualUsedCents: c(s.individualUsed),
      pooledUsedCents: c(s.pooledUsed),
      pooledLimitCents: c(s.pooledLimit),
      pooledRemainingCents: c(s.pooledRemaining),
      totalSpendCents: c(s.totalSpend),
    },
  };
}

export function normalizeBillingCycle(json) {
  if (!isObj(json)) return null;
  const start = toMs(json.startDateEpochMillis);
  const end = toMs(json.endDateEpochMillis);
  return start === null && end === null ? null : { start, end };
}

export function normalizeHardLimit(json) {
  if (!isObj(json)) return null;
  return { hardLimitCents: toCents(json.hardLimit, 'hardLimit') };
}

export function normalizePlanInfo(json) {
  const p = isObj(json) && isObj(json.planInfo) ? json.planInfo : null;
  if (!p) return null;
  return {
    planName: str(p.planName),
    price: str(p.price),
    includedUsagePeriod: str(p.includedUsagePeriod),
    billingCycleEnd: toMs(p.billingCycleEnd),
  };
}

export function normalizeStripe(json) {
  if (!isObj(json)) return null;
  return {
    membershipType: str(json.membershipType),
    individualMembershipType: str(json.individualMembershipType),
    teamMembershipType: str(json.teamMembershipType),
    isYearlyPlan: bool(json.isYearlyPlan),
    isTeamMember: bool(json.isTeamMember),
    isOnBillableAuto: bool(json.isOnBillableAuto),
    isOnStudentPlan: bool(json.isOnStudentPlan),
    lastPaymentFailed: bool(json.lastPaymentFailed),
    pendingCancellationDate: json.pendingCancellationDate == null ? null : String(json.pendingCancellationDate),
    trialEligible: bool(json.trialEligible),
    trialLengthDays: int(json.trialLengthDays),
    customerBalanceCents: toCents(json.customerBalance, 'balance'),
  };
}

export function normalizeLegacyUsage(json) {
  if (!isObj(json)) return null;
  const out = { startOfMonth: toMs(json.startOfMonth), models: {} };
  for (const [key, value] of Object.entries(json)) {
    if (key === 'startOfMonth' || !isObj(value)) continue;
    out.models[key] = {
      numRequests: int(value.numRequests),
      numRequestsTotal: int(value.numRequestsTotal),
      numTokens: int(value.numTokens),
      maxRequestUsage: int(value.maxRequestUsage),
      maxTokenUsage: int(value.maxTokenUsage),
    };
  }
  return out;
}

// Team spend lists every member (with e-mail and name). Keep only the team
// level numbers and the row of the signed-in user, matched by numeric id.
export function normalizeTeamSpend(json, userId) {
  if (!isObj(json)) return null;
  const rows = Array.isArray(json.teamMemberSpend) ? json.teamMemberSpend : [];
  const own = userId == null ? null : rows.find((r) => isObj(r) && toNumber(r.userId) === userId) || null;
  const c = (v) => toCents(v, 'teamSpend');
  return {
    totalMembers: int(json.totalMembers),
    totalPages: int(json.totalPages),
    maxUserSpendCents: c(json.maxUserSpendCents),
    limitedUserCount: int(json.limitedUserCount),
    subscriptionLimitedUsers: int(json.subscriptionLimitedUsers),
    hasAnyFreeUsage: bool(json.hasAnyFreeUsage),
    hasAnySpendLimitOverrides: bool(json.hasAnySpendLimitOverrides),
    unifiedIncludedUsage: bool(json.unifiedIncludedUsage),
    subscriptionCycleStart: toMs(json.subscriptionCycleStart),
    nextCycleStart: toMs(json.nextCycleStart),
    own: own && {
      spendCents: c(own.spendCents),
      includedSpendCents: c(own.includedSpendCents),
      pctTotal: toNumber(own.totalPercentUsed),
      pctAuto: toNumber(own.autoPercentUsed),
      pctApi: toNumber(own.apiPercentUsed),
    },
  };
}

export function normalizeAggregates(json) {
  if (!isObj(json)) return null;
  const rows = Array.isArray(json.aggregations) ? json.aggregations : [];
  return {
    cycleStart: toMs(json.startDate),
    totals: {
      costCents: toCents(json.totalCostCents, 'aggregates'),
      inputTokens: int(json.totalInputTokens),
      outputTokens: int(json.totalOutputTokens),
      cacheReadTokens: int(json.totalCacheReadTokens),
      cacheWriteTokens: int(json.totalCacheWriteTokens),
    },
    models: rows
      .filter((r) => isObj(r) && typeof r.modelIntent === 'string')
      .map((r) => ({
        model: r.modelIntent,
        tier: int(r.tier),
        inputTokens: int(r.inputTokens),
        outputTokens: int(r.outputTokens),
        cacheReadTokens: int(r.cacheReadTokens),
        cacheWriteTokens: int(r.cacheWriteTokens),
        totalCents: toCents(r.totalCents, 'aggregates'),
      })),
  };
}

// The key of an event is its usageEventId (unique and stable across responses).
// Without one, a hash of timestamp, model, cost and conversation is used, with an
// ordinal so identical events inside one response stay distinct but stable.
// The conversation id is kept only as a short hash (a grouping key), the owner
// id only to drop events that are not the signed-in user's.
export async function normalizeEvents(json) {
  if (!isObj(json)) return null;
  const list = Array.isArray(json.usageEventsDisplay) ? json.usageEventsDisplay : [];
  const seen = new Map();
  const events = [];
  for (const e of list) {
    if (!isObj(e)) continue;
    const ts = toMs(e.timestamp);
    const model = str(e.model);
    const charged = toCents(e.chargedCents, 'events');
    if (ts === null || model === null || charged === null) continue;
    const convo = str(e.conversationId) || '';
    const base = `${ts}|${model}|${charged}|${convo}`;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    const tu = isObj(e.tokenUsage) ? e.tokenUsage : null;
    const eventId = str(e.usageEventId);
    events.push({
      key: eventId || (await shortHash(n ? `${base}|${n}` : base, 32)),
      owningUser: int(e.owningUser),
      ts,
      model,
      kind: str(e.kind),
      chargedCents: charged,
      tokenFeeCents: toCents(e.cursorTokenFee, 'events'),
      tokenCostCents: tu ? toCents(tu.totalCents, 'events') : null,
      requestCost: toNumber(e.requestsCosts),
      inputTokens: tu ? int(tu.inputTokens) : null,
      outputTokens: tu ? int(tu.outputTokens) : null,
      cacheReadTokens: tu ? int(tu.cacheReadTokens) : null,
      cacheWriteTokens: tu ? int(tu.cacheWriteTokens) : null,
      isChargeable: bool(e.isChargeable),
      isHeadless: bool(e.isHeadless),
      isTokenBased: bool(e.isTokenBasedCall),
      isCloudAgent: e.cloudAgentId ? 1 : 0,
      isServiceAccount: e.serviceAccountId ? 1 : 0,
      costLabel: str(e.usageBasedCosts),
      convoHash: convo ? await shortHash(convo, 16) : null,
    });
  }
  return { total: int(json.totalUsageEventsCount), count: list.length, events };
}

export function normalizeUserAnalytics(json) {
  if (!isObj(json)) return null;
  const days = Array.isArray(json.dailyMetrics) ? json.dailyMetrics : [];
  return {
    days: days
      .filter((d) => isObj(d) && toMs(d.date) !== null)
      .map((d) => ({
        dateMs: toMs(d.date),
        agentRequests: int(d.agentRequests),
        subscriptionIncludedReqs: int(d.subscriptionIncludedReqs),
        usageBasedReqs: int(d.usageBasedReqs),
        linesAdded: int(d.linesAdded),
        linesDeleted: int(d.linesDeleted),
        acceptedLinesAdded: int(d.acceptedLinesAdded),
        acceptedLinesDeleted: int(d.acceptedLinesDeleted),
        totalAccepts: int(d.totalAccepts),
        totalApplies: int(d.totalApplies),
        models: (Array.isArray(d.modelUsage) ? d.modelUsage : [])
          .filter((m) => isObj(m) && typeof m.name === 'string')
          .map((m) => ({ model: m.name, count: int(m.count) ?? 0 })),
      })),
  };
}
