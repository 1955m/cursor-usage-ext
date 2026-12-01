// The billing cycle as the x axis of every time chart. One place decides the
// range and the list of days, so no chart derives its own from its data points
// (snapshots only start when the extension was installed; the cycle does not).
// Days are local calendar days of the browser, as everywhere else.

export const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n) => String(n).padStart(2, '0');

export function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function startOfDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Start of the next local day (DST-safe, unlike +24h).
export function nextDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

const MAX_DAYS = 400; // a broken cycle row must not make a chart with thousands of slots

/**
 * @param {{cycleStart: number, cycleEnd: number|null, now: number}} o  cycle start inclusive, end exclusive (API)
 * @returns {{start: number, end: number, domain: [number, number], days: {key: string, ts: number, end: number, future: boolean}[]}}
 *   `domain` is the x domain of every line chart; `days` has one slot for every local day that
 *   overlaps the cycle, including the days still to come (`future`), which stay empty.
 */
export function cycleRange({ cycleStart, cycleEnd, now }) {
  const start = cycleStart;
  const end = cycleEnd ?? nextDay(Math.max(now, start)); // no end known: through the end of today
  const days = [];
  for (let t = startOfDay(start); t < end && days.length < MAX_DAYS; t = nextDay(t)) {
    days.push({ key: dayKey(t), ts: t, end: nextDay(t), future: t > now });
  }
  return { start, end, domain: [start, end], days };
}
