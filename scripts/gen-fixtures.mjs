// Writes the synthetic API responses unit tests read (test/fixtures/*.json).
// Every value comes from test/mock-server/world.js: invented, round, seeded.
// Run `npm run fixtures` after changing the generator; a unit test fails if the
// committed files drift from what this script produces.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorld } from '../test/mock-server/world.js';

export const FIXTURE_NOW = Date.UTC(2026, 9, 15, 12, 0, 0);
export const FIXTURE_CYCLE_START = Date.UTC(2026, 9, 1, 0, 0, 0);

export function buildFixtures() {
  const world = createWorld({ cycleStart: FIXTURE_CYCLE_START, now: FIXTURE_NOW, eventsPerDay: 6, limitCents: 5000, seed: 11 });
  const ask = (method, path, body, query) => world.handle({ method, path, body, query }).body;
  const out = {
    teams: ask('POST', '/api/dashboard/teams', {}),
    pricing: ask('POST', '/api/dashboard/is-on-new-pricing', {}),
    summary: ask('GET', '/api/usage-summary', undefined, { teamId: '1000001' }),
    period: ask('POST', '/api/dashboard/get-current-period-usage', { teamId: 1000001 }),
    cycle: ask('POST', '/api/dashboard/get-current-billing-cycle', { teamId: 1000001 }),
    'hard-limit': ask('POST', '/api/dashboard/get-hard-limit', { teamId: 1000001 }),
    'plan-info': ask('POST', '/api/dashboard/get-plan-info', {}),
    stripe: ask('GET', '/api/auth/stripe'),
    'team-spend': ask('POST', '/api/dashboard/get-team-spend', { teamId: 1000001, page: 1, pageSize: 50 }),
    'legacy-usage': ask('GET', '/api/usage', undefined, { user: '2000001' }),
    aggregates: ask('POST', '/api/dashboard/get-aggregated-usage-events', { teamId: 1000001, useMonthlyBillingCycleStart: true }),
    events: ask('POST', '/api/dashboard/get-filtered-usage-events', { startDate: String(FIXTURE_CYCLE_START), endDate: String(FIXTURE_NOW), page: 1, pageSize: 100, teamId: 1000001 }),
    'user-analytics': ask('POST', '/api/dashboard/get-user-analytics', { teamId: 1000001, userId: 0 }),
  };
  world.mode = 'unauthorized';
  out.unauthorized = ask('POST', '/api/dashboard/teams', {});
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'fixtures');
  mkdirSync(dir, { recursive: true });
  for (const [name, json] of Object.entries(buildFixtures())) {
    writeFileSync(join(dir, `${name}.json`), `${JSON.stringify(json, null, 2)}\n`);
  }
  console.log(`fixtures written to ${dir}`);
}
