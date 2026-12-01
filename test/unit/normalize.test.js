import { describe, expect, it } from 'vitest';
import { fixture } from './helpers.js';
import {
  normalizeTeams, normalizePricing, normalizeSummary, normalizeCurrentPeriod, normalizeBillingCycle, normalizeHardLimit, normalizePlanInfo,
  normalizeStripe, normalizeLegacyUsage, normalizeTeamSpend, normalizeAggregates, normalizeEvents, normalizeUserAnalytics, toMs,
} from '../../src/collector/normalize.js';

describe('normalizers on synthetic fixtures', () => {
  it('teams: team id and plan facts, no name', () => {
    const t = normalizeTeams(fixture('teams'));
    expect(t.teamId).toBe(1000001);
    expect(t.team).toMatchObject({ subscriptionStatus: 'active', seats: 5, requestQuotaPerSeat: 500 });
    expect(JSON.stringify(t)).not.toMatch(/Example Team/);
  });

  it('teams: empty list is a teamless account, not an error', () => {
    expect(normalizeTeams({ teams: [] })).toEqual({ teamId: null, team: null });
    expect(normalizeTeams(null)).toEqual({ teamId: null, team: null });
  });

  it('pricing: only the numeric dashboard user id and flags', () => {
    expect(normalizePricing(fixture('pricing'))).toMatchObject({ userId: 2000001, isOnNewPricing: 1 });
  });

  it('summary: percent as given, money in cents, ISO cycle dates', () => {
    const s = normalizeSummary(fixture('summary'));
    const raw = fixture('summary');
    expect(s.plan.pctTotal).toBe(raw.individualUsage.plan.totalPercentUsed);
    expect(s.plan.limitCents).toBe(5000);
    expect(s.cycleStart).toBe(Date.UTC(2026, 9, 1));
    expect(s.cycleEnd).toBe(Date.UTC(2026, 9, 31));
    expect(s.onDemand.limitCents).toBeNull();
    expect(s.teamOnDemand.limitCents).toBe(500000);
  });

  it('current period: epoch-text dates, pooled limit given as text', () => {
    const p = normalizeCurrentPeriod(fixture('period'));
    expect(p.cycleStart).toBe(Date.UTC(2026, 9, 1));
    expect(p.spendLimit.pooledLimitCents).toBe(500000);
    expect(p.plan.totalSpendCents).toBeGreaterThan(0);
    expect(p.autoBucketModels.length).toBeGreaterThan(0);
  });

  it('billing cycle, hard limit (dollars to cents), plan info, stripe, legacy usage', () => {
    expect(normalizeBillingCycle(fixture('cycle'))).toEqual({ start: Date.UTC(2026, 9, 1), end: Date.UTC(2026, 9, 31) });
    expect(normalizeHardLimit(fixture('hard-limit'))).toEqual({ hardLimitCents: 10000 });
    expect(normalizePlanInfo(fixture('plan-info'))).toMatchObject({ planName: 'Team', price: '$40' });
    const st = normalizeStripe(fixture('stripe'));
    expect(st).toMatchObject({ membershipType: 'enterprise', isYearlyPlan: 0, customerBalanceCents: 0, pendingCancellationDate: null });
    expect(JSON.stringify(st)).not.toMatch(/pay-synthetic/);
    const legacy = normalizeLegacyUsage(fixture('legacy-usage'));
    expect(legacy.models['gpt-4']).toMatchObject({ numRequests: 0, maxRequestUsage: null });
  });

  it('team spend keeps team numbers and the own row only', () => {
    const t = normalizeTeamSpend(fixture('team-spend'), 2000001);
    expect(t.totalMembers).toBe(2);
    expect(t.own.spendCents).toBeGreaterThan(0);
    expect(normalizeTeamSpend(fixture('team-spend'), 424242).own).toBeNull();
    expect(JSON.stringify(t)).not.toMatch(/Member \d/);
  });

  it('aggregates: token counts arrive as text and become numbers', () => {
    const a = normalizeAggregates(fixture('aggregates'));
    expect(a.cycleStart).toBe(Date.UTC(2026, 9, 1));
    expect(a.models.length).toBeGreaterThan(3);
    expect(typeof a.models[0].inputTokens).toBe('number');
    const sum = a.models.reduce((s, m) => s + m.totalCents, 0);
    expect(Math.abs(sum - a.totals.costCents)).toBeLessThan(0.5);
  });

  it('events: keyed by usageEventId, conversation kept only as a short hash', async () => {
    const n = await normalizeEvents(fixture('events'));
    expect(n.total).toBe(63);
    expect(n.events).toHaveLength(63);
    const e = n.events[0];
    expect(e.key).toMatch(/^evt-\d+-\d{5}$/);
    expect(e.convoHash).toMatch(/^[0-9a-f]{16}$/);
    expect(e.owningUser).toBe(2000001);
    expect(JSON.stringify(n)).not.toMatch(/conv-\d/);
    expect(new Set(n.events.map((x) => x.key)).size).toBe(63);
    expect(e.cacheWriteTokens === null || typeof e.cacheWriteTokens === 'number').toBe(true);
  });

  it('events: an event without tokenUsage is kept with null token fields', async () => {
    const n = await normalizeEvents({ usageEventsDisplay: [{ usageEventId: 'e1', timestamp: '5', model: 'm', chargedCents: 0, isChargeable: false }] });
    expect(n.events[0]).toMatchObject({ key: 'e1', chargedCents: 0, inputTokens: null, tokenCostCents: null, isChargeable: 0 });
  });

  it('events: without a usageEventId the key is a hash of time, model, cost and conversation', async () => {
    const a = await normalizeEvents({ usageEventsDisplay: [{ timestamp: '5', model: 'm', chargedCents: 1, conversationId: 'c' }] });
    expect(a.events[0].key).toMatch(/^[0-9a-f]{32}$/);
  });

  it('events: identical events inside one response keep distinct, stable keys', async () => {
    const one = { chargedCents: 5, conversationId: 'c1', model: 'm', timestamp: '1000', cursorTokenFee: 0 };
    const a = await normalizeEvents({ totalUsageEventsCount: 2, usageEventsDisplay: [one, one] });
    const b = await normalizeEvents({ totalUsageEventsCount: 2, usageEventsDisplay: [one, one] });
    expect(a.events[0].key).not.toBe(a.events[1].key);
    expect(a.events.map((e) => e.key)).toEqual(b.events.map((e) => e.key));
  });

  it('events: a row missing time, model or cost is dropped, not stored half-empty', async () => {
    const n = await normalizeEvents({ usageEventsDisplay: [{ model: 'm', chargedCents: 1 }, { timestamp: '5', chargedCents: 1 }, { timestamp: '5', model: 'm' }] });
    expect(n.events).toHaveLength(0);
  });

  it('user analytics: per day numbers and model counts', () => {
    const a = normalizeUserAnalytics(fixture('user-analytics'));
    expect(a.days.length).toBeGreaterThan(5);
    expect(a.days[0].models.length).toBeGreaterThan(0);
    expect(a.days[0].agentRequests).toBeGreaterThan(0);
  });

  it('shapes that are not objects give null instead of throwing', () => {
    for (const fn of [normalizeSummary, normalizeCurrentPeriod, normalizeBillingCycle, normalizeHardLimit, normalizePlanInfo, normalizeStripe, normalizeAggregates, normalizeUserAnalytics]) {
      expect(fn('x')).toBeNull();
      expect(fn(null)).toBeNull();
    }
  });

  it('toMs reads epoch text, numbers and ISO strings', () => {
    expect(toMs('1700000000000')).toBe(1700000000000);
    expect(toMs('2026-10-01T00:00:00.000Z')).toBe(Date.UTC(2026, 9, 1));
    expect(toMs('')).toBeNull();
    expect(toMs('soon')).toBeNull();
  });
});
