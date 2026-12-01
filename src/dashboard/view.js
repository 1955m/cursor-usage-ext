// The view model every dashboard section reads: the stored rows of one cycle plus what is
// derived from them. Pure (no DOM, no I/O) so it can be tested on its own.
import { dailyBreakdown, daysLeft, extraCheck, modelShares, todayTotals } from '../shared/aggregate.js';
import { cycleRange } from '../shared/cycle.js';

// d: dashboardData() of one cycle; now: epoch ms.
export function deriveView(d, now) {
  const cycle = d.cycle;
  const range = cycleRange({ cycleStart: cycle.cycle_start, cycleEnd: cycle.cycle_end, now });
  // slots: every day of the billing cycle (charts); days: the ones up to today (tables and totals)
  const slots = dailyBreakdown(d.events, { cycleStart: cycle.cycle_start, cycleEnd: cycle.cycle_end, now }, { all: true });
  const days = slots.filter((x) => !x.future);
  const sum = (k) => days.reduce((s, x) => s + x[k], 0);
  const snap = d.latest || {};
  return {
    ...d,
    now,
    snap,
    range,
    slots,
    days,
    shares: modelShares(d.events),
    totals: { cents: sum('cents'), requests: sum('requests'), covered: sum('coveredCents'), extra: sum('extraCents'), other: sum('otherCents') },
    extraCheck: extraCheck(snap.ondemand_used_cents, sum('extraCents')),
    today: todayTotals(d.events, now),
    daysLeft: daysLeft(cycle.cycle_end, now),
    mount: [],
  };
}
