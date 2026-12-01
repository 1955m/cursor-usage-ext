import { describe, expect, it } from 'vitest';
import { teamPoolLine } from '../../src/dashboard/chartdata.js';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2026, 9, 2);
// The view model only needs the range and the stored snapshots; synthetic values.
const view = (snapshots) => ({ range: { start: START, domain: [START, START + 31 * DAY] }, snapshots });

describe('team pool chart points', () => {
  it('draws the stored readings only: a reading without the pool is skipped, never 0', () => {
    const snapshots = [
      { taken_at: START + DAY, pooled_used_cents: 40000, hard_limit_cents: 100000 },
      { taken_at: START + 2 * DAY, pooled_used_cents: null, hard_limit_cents: null },
      { taken_at: START + 3 * DAY, pooled_used_cents: 60000, hard_limit_cents: 100000 },
    ];
    const line = teamPoolLine(view(snapshots));
    expect(line.points).toEqual([{ x: START + DAY, y: 40000 }, { x: START + 3 * DAY, y: 60000 }]);
    expect(line.limit).toBe(100000);
    expect(line.since).toBe(START + DAY);
  });

  it('the reference line is the latest stored hard limit', () => {
    const snapshots = [
      { taken_at: START + DAY, pooled_used_cents: 1000, hard_limit_cents: 50000 },
      { taken_at: START + 2 * DAY, pooled_used_cents: 2000, hard_limit_cents: 80000 },
      { taken_at: START + 3 * DAY, pooled_used_cents: 3000, hard_limit_cents: null },
    ];
    expect(teamPoolLine(view(snapshots)).limit).toBe(80000);
  });

  it('no since note when the first stored reading is near the cycle start', () => {
    const snapshots = [{ taken_at: START + 2 * 60 * 60 * 1000, pooled_used_cents: 1000, hard_limit_cents: 100000 }];
    expect(teamPoolLine(view(snapshots)).since).toBeNull();
  });

  it('no readings at all: no points, no limit, no since', () => {
    expect(teamPoolLine(view([{ taken_at: START + DAY, pooled_used_cents: null, hard_limit_cents: null }]))).toEqual({ points: [], since: null, limit: null });
  });
});
