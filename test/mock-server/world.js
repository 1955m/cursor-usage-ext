// A synthetic cursor.com: answers the endpoints in the API map with invented,
// internally consistent data (usage events add up to the summary and the
// percent). Nothing here is real: names are documentation-style, ids are
// readable counters, amounts come from a seeded generator.
//
// Used by the mock HTTP server (end-to-end tests), by scripts/gen-fixtures.mjs
// (the JSON files unit tests read) and by the unit tests directly.

const DAY = 24 * 60 * 60 * 1000;

export const SYNTH = Object.freeze({ teamId: 1000001, userId: 2000001 });

export const MODELS = [
  { name: 'claude-sonnet-5-5-high', weight: 30, cents: 22 },
  { name: 'claude-sonnet-5-5-xhigh', weight: 20, cents: 40 },
  { name: 'claude-opus-5-5-medium', weight: 6, cents: 90 },
  { name: 'claude-haiku-5-5-thinking-high', weight: 12, cents: 6 },
  { name: 'claude-haiku-5-5-thinking-max', weight: 6, cents: 9 },
  { name: 'claude-haiku-5-5-thinking-xhigh', weight: 6, cents: 12 },
  { name: 'gpt-5.6-luna-xhigh', weight: 8, cents: 35 },
  { name: 'grok-4.7', weight: 4, cents: 10 },
  { name: 'grok-4.7-high', weight: 4, cents: 14 },
  { name: 'grok-4.7-high-fast', weight: 2, cents: 12 },
  { name: 'grok-4.7-low', weight: 2, cents: 4 },
  { name: 'grok-4.7-xhigh', weight: 4, cents: 25 },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * @param {object} o
 * @param {number} o.cycleStart      epoch ms, midnight UTC of the first cycle day
 * @param {number} [o.cycleDays=30]
 * @param {number} [o.now]           the server's clock (events after it do not exist yet)
 * @param {number} [o.limitCents=20000]   included allowance
 * @param {number} [o.eventsPerDay=24]
 * @param {number} [o.seed=7]
 * @param {number} [o.bonusCents=0]
 * @param {number[]|null} [o.extraDays]  day indexes (0 = first cycle day) whose events are all usage based (extra);
 *   when set it replaces the "extra after the plan pool is used up" rule
 * @param {number[]} [o.zeroDays]        day indexes without any event
 * @param {[number, number]} [o.dayWindow=[1, 15]]  hours after midnight in which a day's events happen
 * @param {number} [o.hardLimitDollars=100]     the team hard limit (get-hard-limit answers whole dollars)
 * @param {number} [o.pooledLimitCents=500000]  the team's pooled spend limit
 * @param {{from: number, cursor: number, other: number}[]|null} [o.pools=null]  the two included pools, in cents, from a moment on
 *   (a later entry is a plan change). When set the world behaves like the pooled plans: Grok and Composer events draw from the
 *   Cursor pool, every other model from the Other pool; an event is plan-covered while its pool has room and usage based (extra)
 *   after that; autoPercentUsed / apiPercentUsed are the pools' own percents, clamped at 100, and totalPercentUsed the blend.
 *   `extraDays` is ignored then.
 * @param {number|null} [o.pooledUsedCents=null]  what the whole team has used of the pool; null follows the extra
 *   (usage based) spend of the events. Settable at any time (POST /__control), so a test can walk the pool through a cycle.
 */
export function createWorld(o) {
  const cfg = {
    cycleDays: 30, limitCents: 20000, eventsPerDay: 24, seed: 7, bonusCents: 0, hardLimitDollars: 100, pooledLimitCents: 500000, pooledUsedCents: null,
    teamless: false, extraDays: null, zeroDays: [], dayWindow: [1, 15], pools: null, ...o,
  };
  cfg.now = cfg.now ?? cfg.cycleStart + 10 * DAY;
  const world = { cfg, mode: 'ok', delayMs: 0, cookieRequired: false };

  let cache = null;
  function allEvents() {
    const key = [cfg.cycleStart, cfg.cycleDays, cfg.eventsPerDay, cfg.seed, cfg.dayWindow, cfg.zeroDays, cfg.extraDays, cfg.limitCents, cfg.bonusCents, JSON.stringify(cfg.pools)].join('|');
    if (cache && cache.key === key) return cache.events;
    const rnd = mulberry32(cfg.seed + Math.floor(cfg.cycleStart / DAY));
    const totalWeight = MODELS.reduce((s, m) => s + m.weight, 0);
    const events = [];
    let n = 0;
    for (let d = 0; d < cfg.cycleDays; d += 1) {
      const dayStart = cfg.cycleStart + d * DAY;
      const dow = new Date(dayStart).getUTCDay();
      const mult = dow === 0 || dow === 6 ? 0.3 : 1;
      const count = cfg.zeroDays.includes(d) ? 0 : Math.floor(cfg.eventsPerDay * mult * (0.6 + 0.8 * rnd()));
      let convo = 0;
      for (let i = 0; i < count; i += 1) {
        let pick = rnd() * totalWeight;
        const model = MODELS.find((m) => (pick -= m.weight) < 0) || MODELS[0];
        const ts = dayStart + Math.floor((cfg.dayWindow[0] + rnd() * (cfg.dayWindow[1] - cfg.dayWindow[0])) * 3600 * 1000);
        if (rnd() < 0.25) convo += 1;
        const total = round2(model.cents * (0.3 + 1.4 * rnd()));
        const fee = rnd() < 0.4 ? 0 : round2(total * 0.1);
        const input = Math.floor(20 + rnd() * 90);
        const output = Math.floor(800 + rnd() * 6000);
        const cacheRead = Math.floor(50000 + rnd() * 900000);
        const cacheWrite = rnd() < 0.7 ? Math.floor(2000 + rnd() * 300000) : undefined;
        n += 1;
        const chargeable = rnd() >= 0.04;
        const noUsage = rnd() < 0.03; // a few events carry no tokenUsage object and cost nothing
        const ev = {
          chargedCents: chargeable && !noUsage ? round2(total + fee) : 0,
          conversationId: `conv-${d}-${convo}`,
          cursorTokenFee: fee,
          isChargeable: chargeable && !noUsage,
          isHeadless: rnd() < 0.08,
          isTokenBasedCall: true,
          kind: 'USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS',
          model: model.name,
          owningTeam: String(SYNTH.teamId),
          owningUser: String(SYNTH.userId),
          requestsCosts: round2(0.5 + rnd() * 4),
          serviceAccountId: '',
          timestamp: String(ts),
          tokenUsage: { cacheReadTokens: cacheRead, inputTokens: input, outputTokens: output, totalCents: total },
          usageBasedCosts: `$${(total / 100).toFixed(2)}`,
          usageEventId: `evt-${Math.floor(cfg.cycleStart / DAY) % 10000}-${String(n).padStart(5, '0')}`,
        };
        if (cacheWrite !== undefined) ev.tokenUsage.cacheWriteTokens = cacheWrite;
        if (noUsage) delete ev.tokenUsage;
        if (rnd() < 0.03) ev.cloudAgentId = `agent-${n}`;
        events.push(ev);
      }
    }
    // Like the real service: events are plan-covered until the plan pool (included
    // allowance plus free bonus) is used up; after that they are usage based (extra).
    events.sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
    const pool = cfg.limitCents + cfg.bonusCents;
    let covered = 0;
    const poolCovered = { cursor: 0, other: 0 };
    for (const ev of events) {
      if (cfg.pools) {
        const which = poolOfEvent(ev);
        const size = poolSizesAt(Number(ev.timestamp))[which];
        if (poolCovered[which] >= size) {
          ev.kind = 'USAGE_EVENT_KIND_USAGE_BASED';
        } else {
          poolCovered[which] += ev.chargedCents;
        }
      } else if (cfg.extraDays) {
        const day = Math.floor((Number(ev.timestamp) - cfg.cycleStart) / DAY);
        if (cfg.extraDays.includes(day)) ev.kind = 'USAGE_EVENT_KIND_USAGE_BASED';
      } else if (covered >= pool) {
        ev.kind = 'USAGE_EVENT_KIND_USAGE_BASED';
      } else {
        covered += ev.chargedCents;
      }
    }
    events.reverse(); // newest first
    cache = { key, events };
    return events;
  }

  // The pool an event draws from, and the pools' sizes at a moment (the latest entry that has started).
  const poolOfEvent = (ev) => (/^(grok|composer)/.test(ev.model) ? 'cursor' : 'other');
  const poolSizesAt = (ts) => {
    const list = [...cfg.pools].sort((a, b) => a.from - b.from);
    const entry = [...list].reverse().find((p) => p.from <= ts) || list[0];
    return { cursor: entry.cursor, other: entry.other };
  };

  const visibleEvents = () => allEvents().filter((e) => Number(e.timestamp) <= cfg.now);
  const cycleEnd = () => cfg.cycleStart + cfg.cycleDays * DAY;

  function totals() {
    const events = visibleEvents();
    const sumKind = (usageBased) => events.filter((e) => (e.kind === 'USAGE_EVENT_KIND_USAGE_BASED') === usageBased).reduce((s, e) => s + e.chargedCents, 0);
    const spend = sumKind(false); // plan-covered: included plus bonus
    const onDemand = sumKind(true); // extra
    const pool = cfg.limitCents + cfg.bonusCents;
    let pct = pool > 0 ? Math.min(99.9, (spend / pool) * 100) : 0;
    let pctAuto = round2(pct * 0.99);
    let pctApi = Math.round(100 + pct * 3);
    if (cfg.pools) {
      const size = poolSizesAt(cfg.now);
      const used = { cursor: 0, other: 0 };
      for (const e of events) if (e.kind !== 'USAGE_EVENT_KIND_USAGE_BASED') used[poolOfEvent(e)] += e.chargedCents;
      pct = Math.min(100, (spend / (size.cursor + size.other)) * 100);
      pctAuto = Math.min(100, (used.cursor / size.cursor) * 100);
      pctApi = Math.min(100, (used.other / size.other) * 100);
    }
    const included = Math.min(spend, cfg.limitCents);
    const bonusUsed = spend - included;
    return { events, spend, pct, pctAuto, pctApi, included, bonusUsed, onDemand };
  }

  // The team pool: its limit and what the whole team has used. Unless pooledUsedCents is set it follows the
  // extra (usage based) spend of the events, the way it always did here.
  function pool(t) {
    const used = cfg.pooledUsedCents ?? t.onDemand;
    return { used, limit: cfg.pooledLimitCents, remaining: cfg.pooledLimitCents - used };
  }

  const iso = (ms) => new Date(ms).toISOString();
  const text = (ms) => String(ms);

  const handlers = {
    'POST /api/dashboard/teams': () => ({
      teams: cfg.teamless ? [] : [{
        adminOnlyUsagePricing: false, allowSso: false, bedrockAssumerRoleArn: '', billingCycleEnd: text(cycleEnd()), billingCycleStart: text(cfg.cycleStart),
        billingSource: 'BILLING_SOURCE_STRIPE', grantedPermissions: ['PERMISSION_VIEW_USAGE'], hasBilling: true, id: SYNTH.teamId,
        individualSpendLimitsBlocked: false, isDirectMember: true, membershipType: 'SELF_SERVE', name: 'Example Team', pricingStrategy: 'PRICING_STRATEGY_TIERED',
        privateInferenceEnablement: 'PRIVATE_INFERENCE_DISABLED', purchasedSeats: 0, requestQuotaPerSeat: 500, role: 'TEAM_ROLE_MEMBER', seats: 5,
        selfServeTieredPricingEnabled: true, subscriptionStatus: 'active',
      }],
    }),
    'POST /api/dashboard/is-on-new-pricing': () => ({ dashboardUserId: SYNTH.userId, hasAutoSpillover: true, hasTieredSelfServeTeamSpillover: true, isOnNewPricing: true }),
    'GET /api/usage-summary': () => {
      const t = totals();
      const team = pool(t);
      return {
        autoModelSelectedDisplayMessage: `You've used ${Math.round(t.pct)}% of your included total usage`,
        namedModelSelectedDisplayMessage: 'Named models draw on the API pool.',
        billingCycleEnd: iso(cycleEnd()),
        billingCycleStart: iso(cfg.cycleStart),
        individualUsage: {
          onDemand: { enabled: true, limit: null, remaining: null, used: Math.round(t.onDemand) },
          plan: {
            apiPercentUsed: t.pctApi,
            autoPercentUsed: t.pctAuto,
            breakdown: { bonus: Math.round(t.bonusUsed), included: Math.round(t.included), total: Math.round(t.spend) },
            enabled: true,
            limit: cfg.limitCents,
            remaining: Math.max(0, Math.round(cfg.limitCents - t.included)),
            totalPercentUsed: round2(t.pct),
            used: Math.round(t.included),
          },
        },
        isUnlimited: false,
        limitType: 'team',
        membershipType: 'enterprise',
        teamUsage: { onDemand: { enabled: true, limit: team.limit, remaining: Math.round(team.remaining), used: Math.round(team.used) } },
      };
    },
    'POST /api/dashboard/get-current-period-usage': () => {
      const t = totals();
      const team = pool(t);
      return {
        autoBucketModels: cfg.pools ? MODELS.filter((m) => /^grok/.test(m.name)).map((m) => m.name) : ['claude-haiku-5-5-thinking-high', 'grok-4.7'],
        autoModelSelectedDisplayMessage: 'Auto picks the best model for each request.',
        billingCycleEnd: text(cycleEnd()),
        billingCycleStart: text(cfg.cycleStart),
        displayMessage: t.onDemand > 0 ? "You've hit your usage limit" : `You've used ${Math.round(t.pct)}% of your included usage`,
        displayThreshold: 75,
        enabled: true,
        planUsage: {
          apiPercentUsed: t.pctApi,
          autoPercentUsed: t.pctAuto,
          bonusSpend: Math.round(t.bonusUsed),
          bonusTooltip: "We work with model providers to give you free usage beyond what you've purchased. Amounts may vary.",
          includedSpend: Math.round(t.included),
          limit: cfg.limitCents,
          remainingBonus: cfg.bonusCents - t.bonusUsed > 0,
          totalPercentUsed: round2(t.pct),
          totalSpend: Math.round(t.spend),
        },
        spendLimitUsage: {
          individualUsed: Math.round(t.onDemand),
          limitType: 'team',
          pooledLimit: String(team.limit),
          pooledRemaining: String(Math.round(team.remaining)),
          pooledUsed: Math.round(team.used),
          totalSpend: Math.round(t.onDemand),
        },
      };
    },
    'POST /api/dashboard/get-current-billing-cycle': () => ({ endDateEpochMillis: text(cycleEnd()), startDateEpochMillis: text(cfg.cycleStart) }),
    'POST /api/dashboard/get-monthly-billing-cycle': () => ({ endDateEpochMillis: text(cycleEnd()), startDateEpochMillis: text(cfg.cycleStart) }),
    'POST /api/dashboard/get-hard-limit': () => ({ hardLimit: cfg.hardLimitDollars }),
    'POST /api/dashboard/get-plan-info': () => ({ planInfo: { billingCycleEnd: text(cycleEnd()), includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_MONTHLY', planName: 'Team', price: '$40' } }),
    'GET /api/auth/stripe': () => ({
      customerBalance: 0, individualMembershipType: 'free', isOnBillableAuto: false, isOnStudentPlan: false, isTeamMember: true, isYearlyPlan: false,
      lastPaymentFailed: false, membershipType: 'enterprise', paymentId: 'pay-synthetic', paymentRecoveryAction: null, pendingCancellationDate: null,
      studentDiscountApplied: false, teamId: SYNTH.teamId, teamMembershipType: 'team', trialEligible: false, trialLengthDays: 14, trialWasCancelled: false, verifiedStudent: false,
    }),
    'POST /api/dashboard/get-team-spend': () => {
      const t = totals();
      return {
        hasAnyFreeUsage: false, hasAnySpendLimitOverrides: false, limitedUserCount: 0, maxUserSpendCents: Math.round(t.spend), mergedSeatRail: false,
        nextCycleStart: text(cycleEnd()), selfServeTieredPricingEnabled: true, subscriptionCycleStart: text(cfg.cycleStart), subscriptionLimitedUsers: 0,
        teamMemberSpend: [
          { apiPercentUsed: t.pctApi, autoPercentUsed: t.pctAuto, billingTier: 'tier-a', includedSpendCents: Math.round(t.included), name: 'Member 1', role: 'member', spendCents: Math.round(t.spend), totalPercentUsed: round2(t.pct), userId: SYNTH.userId },
          { billingTier: 'tier-a', name: 'Member 2', role: 'member', userId: SYNTH.userId + 1 },
        ],
        totalByRole: [{ count: 2, role: 'member' }], totalMembers: 2, totalPages: 1, unifiedIncludedUsage: true,
      };
    },
    'GET /api/usage': () => ({
      'gpt-4': { maxRequestUsage: null, maxTokenUsage: null, numRequests: 0, numRequestsTotal: 0, numTokens: 0 },
      startOfMonth: iso(cfg.cycleStart),
    }),
    'POST /api/dashboard/get-aggregated-usage-events': () => {
      const { events } = totals();
      const by = new Map();
      for (const e of events.filter((x) => x.tokenUsage && x.kind !== 'USAGE_EVENT_KIND_USAGE_BASED')) {
        const a = by.get(e.model) || { cacheReadTokens: 0, cacheWriteTokens: 0, inputTokens: 0, outputTokens: 0, totalCents: 0, hasWrite: false };
        a.cacheReadTokens += e.tokenUsage.cacheReadTokens;
        if (e.tokenUsage.cacheWriteTokens !== undefined) { a.cacheWriteTokens += e.tokenUsage.cacheWriteTokens; a.hasWrite = true; }
        a.inputTokens += e.tokenUsage.inputTokens;
        a.outputTokens += e.tokenUsage.outputTokens;
        a.totalCents += e.tokenUsage.totalCents;
        by.set(e.model, a);
      }
      const rows = [...by.entries()].map(([model, a]) => {
        const r = { cacheReadTokens: String(a.cacheReadTokens), inputTokens: String(a.inputTokens), modelIntent: model, outputTokens: String(a.outputTokens), tier: 1, totalCents: round2(a.totalCents) };
        if (a.hasWrite) r.cacheWriteTokens = String(a.cacheWriteTokens);
        return r;
      });
      const sum = (k) => String(rows.reduce((s, r) => s + Number(r[k] || 0), 0));
      return {
        aggregations: rows, startDate: text(cfg.cycleStart),
        totalCacheReadTokens: sum('cacheReadTokens'), totalCacheWriteTokens: sum('cacheWriteTokens'),
        totalCostCents: round2(rows.reduce((s, r) => s + r.totalCents, 0)), totalInputTokens: sum('inputTokens'), totalOutputTokens: sum('outputTokens'),
      };
    },
    'POST /api/dashboard/get-filtered-usage-events': (req) => {
      const b = req.body || {};
      const from = Number(b.startDate ?? 0);
      const to = Number(b.endDate ?? Number.MAX_SAFE_INTEGER);
      const matching = visibleEvents().filter((e) => Number(e.timestamp) >= from && Number(e.timestamp) <= to);
      const page = Math.max(1, Number(b.page ?? 1));
      const size = Math.max(1, Number(b.pageSize ?? 100));
      return { totalUsageEventsCount: matching.length, usageEventsDisplay: matching.slice((page - 1) * size, page * size) };
    },
    'POST /api/dashboard/get-user-analytics': () => {
      const days = new Map();
      for (const e of visibleEvents()) {
        const ds = Math.floor(Number(e.timestamp) / DAY) * DAY;
        const d = days.get(ds) || { agentRequests: 0, models: new Map(), usageBased: 0, included: 0 };
        d.agentRequests += 1;
        d.models.set(e.model, (d.models.get(e.model) || 0) + 1);
        if (e.kind === 'USAGE_EVENT_KIND_USAGE_BASED') d.usageBased += 1; else d.included += 1;
        days.set(ds, d);
      }
      return {
        applyLinesRank: 0,
        dailyMetrics: [...days.entries()].sort((a, b) => a[0] - b[0]).map(([ds, d]) => ({
          acceptedLinesAdded: d.agentRequests * 12, acceptedLinesDeleted: d.agentRequests * 3, agentRequests: d.agentRequests,
          clientVersionUsage: [{ count: d.agentRequests, name: '9.9.9' }], date: text(ds), linesAdded: d.agentRequests * 15, linesDeleted: d.agentRequests * 4,
          modelUsage: [...d.models.entries()].map(([name, count]) => ({ count, name })),
          subscriptionIncludedReqs: d.included, totalAccepts: d.agentRequests * 2, totalApplies: d.agentRequests * 2, usageBasedReqs: d.usageBased,
        })),
        period: { endDate: text(cfg.now), startDate: text(cfg.cycleStart) },
        tabsAcceptedRank: 0, teamAverageApplyLines: 1200, teamAverageTabsAccepted: 40, totalApplyLines: 0, totalMembersInTeam: 2, totalTabsAccepted: 0, totalTeamMembers: 2,
      };
    },
  };

  /** @returns {{status:number, body:unknown, contentType?:string}} */
  world.handle = (req) => {
    if (world.mode === 'unauthorized') {
      return { status: 401, body: { error: { details: [{ debug: { details: { title: 'Not signed in' }, error: 'ERROR_NOT_LOGGED_IN', isExpected: true } }], message: 'Unauthorized' } } };
    }
    if (world.mode === 'html') return { status: 200, body: '<html><body>Sign in</body></html>', contentType: 'text/html; charset=utf-8' };
    if (world.mode === 'error') return { status: 500, body: { error: { message: 'Internal error' } } };
    if (world.mode === 'ratelimit') return { status: 429, body: { error: { message: 'Slow down' } } };
    if (world.mode === 'garbage') return { status: 200, body: 'not json at all', contentType: 'application/json' };
    const fn = handlers[`${req.method} ${req.path}`];
    if (!fn) return { status: 404, body: { error: { message: 'unknown endpoint' } } };
    return { status: 200, body: fn(req) };
  };

  world.totals = totals;
  world.cycleEnd = cycleEnd;
  world.allEvents = allEvents;
  world.setNow = (ms) => { cfg.now = ms; };
  world.setCycle = (cycleStart, extra = {}) => { Object.assign(cfg, extra, { cycleStart }); cache = null; };
  return world;
}

// A fetch() stand-in that answers from a world, for unit tests.
export function worldFetch(world, { origin = 'https://cursor.com' } = {}) {
  const seen = [];
  const impl = async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    const query = Object.fromEntries(u.searchParams.entries());
    seen.push({ method: init.method || 'GET', path: u.pathname, query, body, headers: init.headers || {}, origin: u.origin, credentials: init.credentials });
    const out = world.handle({ method: init.method || 'GET', path: u.pathname, query, body, headers: init.headers || {} });
    const payload = typeof out.body === 'string' ? out.body : JSON.stringify(out.body);
    return new Response(payload, { status: out.status, headers: { 'content-type': out.contentType || 'application/json' } });
  };
  impl.seen = seen;
  impl.origin = origin;
  return impl;
}
