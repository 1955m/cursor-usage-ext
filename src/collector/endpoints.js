// The cursor.com endpoints the collector reads. `id` is the name used in the
// fetch log, in Diagnostics and in the stored raw responses.
// Only usage and limit endpoints are listed; admin, settings, telemetry and
// team-wide analytics endpoints are deliberately left out (docs/api-notes.md).

export const ENDPOINTS = Object.freeze({
  teams: { id: 'teams', method: 'POST', path: '/api/dashboard/teams' },
  pricing: { id: 'pricing', method: 'POST', path: '/api/dashboard/is-on-new-pricing' },
  summary: { id: 'summary', method: 'GET', path: '/api/usage-summary' },
  period: { id: 'period', method: 'POST', path: '/api/dashboard/get-current-period-usage' },
  cycle: { id: 'cycle', method: 'POST', path: '/api/dashboard/get-current-billing-cycle' },
  monthlyCycle: { id: 'monthlyCycle', method: 'POST', path: '/api/dashboard/get-monthly-billing-cycle' },
  hardLimit: { id: 'hardLimit', method: 'POST', path: '/api/dashboard/get-hard-limit' },
  planInfo: { id: 'planInfo', method: 'POST', path: '/api/dashboard/get-plan-info', teamHeader: true },
  stripe: { id: 'stripe', method: 'GET', path: '/api/auth/stripe' },
  teamSpend: { id: 'teamSpend', method: 'POST', path: '/api/dashboard/get-team-spend' },
  legacyUsage: { id: 'legacyUsage', method: 'GET', path: '/api/usage' },
  aggregates: { id: 'aggregates', method: 'POST', path: '/api/dashboard/get-aggregated-usage-events' },
  events: { id: 'events', method: 'POST', path: '/api/dashboard/get-filtered-usage-events' },
  userAnalytics: { id: 'userAnalytics', method: 'POST', path: '/api/dashboard/get-user-analytics' },
});

export const ENDPOINT_IDS = Object.keys(ENDPOINTS);

// Events are fetched in pages of this size, newest first, at most MAX_EVENT_PAGES pages per run.
export const EVENT_PAGE_SIZE = 500;
export const MAX_EVENT_PAGES = 60;
// A full re-read of the cycle's events happens at least this often; in between only the tail.
export const FULL_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const INCREMENTAL_OVERLAP_MS = 24 * 60 * 60 * 1000;
// Bump to make every existing install re-read the current cycle's events from the cycle start once
// (0.1.1: the charts span the whole cycle, so past days must be complete whatever an older build fetched).
export const EVENTS_BACKFILL_VERSION = 2;
