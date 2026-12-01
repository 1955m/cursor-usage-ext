import { describe, expect, it } from 'vitest';
import { freshDb } from './helpers.js';
import { buildSnapshotRow } from '../../src/collector/collect.js';
import { insertSnapshot } from '../../src/db/repo.js';
import { snapshotsInCycle } from '../../src/db/queries.js';
import { teamPoolLine } from '../../src/dashboard/chartdata.js';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 9, 2);
const END = START + 31 * DAY;

// One refresh as the collector stores it: the period read carries the pool, the hard-limit read the limit.
function refresh(db, now, { usedCents, hardLimitCents }) {
  const period = {
    cycleStart: START, cycleEnd: END, plan: {},
    spendLimit: { pooledUsedCents: usedCents, pooledLimitCents: 100000, pooledRemainingCents: usedCents == null ? null : 100000 - usedCents, individualUsedCents: 500 },
  };
  const hardLimit = hardLimitCents == null ? null : { hardLimitCents };
  return insertSnapshot(db, buildSnapshotRow({ now, summary: null, period, hardLimit, cycle: null, team: null }));
}

describe('team pool is stored at every refresh', () => {
  it('each refresh keeps its pool and hard limit, and the history reads them back in order', async () => {
    const { db } = await freshDb();
    refresh(db, START + DAY, { usedCents: 40000, hardLimitCents: 100000 });
    refresh(db, START + 2 * DAY, { usedCents: 45000, hardLimitCents: null }); // the hard-limit read failed this time
    refresh(db, START + 3 * DAY, { usedCents: 60000, hardLimitCents: 100000 });

    const rows = snapshotsInCycle(db, START);
    expect(rows.map((r) => r.pooled_used_cents)).toEqual([40000, 45000, 60000]);
    expect(rows.map((r) => r.hard_limit_cents)).toEqual([100000, null, 100000]);
    expect(rows.map((r) => r.pooled_limit_cents)).toEqual([100000, 100000, 100000]);

    const line = teamPoolLine({ range: { start: START, domain: [START, END] }, snapshots: rows });
    expect(line.points).toEqual([{ x: START + DAY, y: 40000 }, { x: START + 2 * DAY, y: 45000 }, { x: START + 3 * DAY, y: 60000 }]);
    expect(line.limit).toBe(100000);
  });

  it('a refresh without the pool stores null, and the chart leaves it out', async () => {
    const { db } = await freshDb();
    refresh(db, START + DAY, { usedCents: null, hardLimitCents: 100000 });
    refresh(db, START + 2 * DAY, { usedCents: 1000, hardLimitCents: 100000 });
    const rows = snapshotsInCycle(db, START);
    expect(rows[0].pooled_used_cents).toBeNull();
    expect(teamPoolLine({ range: { start: START, domain: [START, END] }, snapshots: rows }).points).toEqual([{ x: START + 2 * DAY, y: 1000 }]);
  });
});
