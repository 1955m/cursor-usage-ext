// Named mock worlds: the situations the dashboard has to get right. Each is a
// createWorld() configuration anchored on `now`, so tests and the end-to-end
// run can use the real clock (the pages read Date.now()).
//
//   midCycleInstall  the cycle started 24 days ago and is 31 days long; the API history covers all of it
//                    (included and usage-based events, a few days of extra spend, a few days without
//                    any event). The extension is installed TODAY, so the database starts empty.
//   extraOnlyToday   same cycle, but the only extra (usage-based) spend happened today.
//   cycleRollover    the billing cycle started today; yesterday still belonged to the previous cycle.
import { createWorld } from './world.js';

const DAY = 24 * 60 * 60 * 1000;
const utcMidnight = (ms) => Math.floor(ms / DAY) * DAY;

// Events of "today" must already exist whenever the test runs, so the day's
// events happen early (inside the hours that have passed since midnight UTC).
function window(now) {
  const hours = (now - utcMidnight(now)) / 3600000;
  return [Math.min(1, hours * 0.2), Math.max(0.25, Math.min(15, hours * 0.9))];
}

export const WORLDS = Object.freeze({
  midCycleInstall: (now) => ({
    cycleStart: utcMidnight(now) - 24 * DAY, cycleDays: 31, now, limitCents: 9000, eventsPerDay: 24, seed: 21,
    extraDays: [9, 10, 17, 24], zeroDays: [3, 4, 12], dayWindow: window(now),
  }),
  extraOnlyToday: (now) => ({
    cycleStart: utcMidnight(now) - 24 * DAY, cycleDays: 31, now, limitCents: 11000, eventsPerDay: 24, seed: 22,
    extraDays: [24], zeroDays: [3, 4, 12], dayWindow: window(now),
  }),
  cycleRollover: (now) => ({
    cycleStart: utcMidnight(now), cycleDays: 31, now, limitCents: 9000, eventsPerDay: 24, seed: 23,
    extraDays: [], zeroDays: [], dayWindow: window(now),
  }),
});

export const WORLD_NAMES = Object.keys(WORLDS);

export function namedWorld(name, now = Date.now(), overrides = {}) {
  if (!WORLDS[name]) throw new Error(`unknown world ${name}`);
  return createWorld({ ...WORLDS[name](now), ...overrides });
}
