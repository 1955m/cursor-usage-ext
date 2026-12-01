// The on/off switch for the 5-minute automatic update, kept in chrome.storage.local
// (default: running) so it survives browser restarts and extension reloads. The
// service worker is the only place that creates or clears the alarm; pages write the
// flag through a message and show it through the storage change listener.

export const AUTO_KEY = 'autoUpdate';

// Sources of a collector run that happen on their own. 'manual', 'resume' and 'test' are asked for.
const AUTOMATIC = new Set(['alarm', 'startup', 'install']);

// { paused, changedAt } from whatever storage holds; anything unexpected means running.
export function parseAuto(raw) {
  return { paused: !!raw && raw.paused === true, changedAt: raw && Number.isFinite(raw.changedAt) ? raw.changedAt : null };
}

// What to do with the alarm: create it (running, missing or with another period), clear it (paused
// and still there), or leave it alone.
export function alarmAction({ paused, alarm, periodMinutes }) {
  if (paused) return alarm ? 'clear' : 'keep';
  return !alarm || alarm.periodInMinutes !== periodMinutes ? 'create' : 'keep';
}

// Whether a run started by `source` may go ahead. While paused only the asked-for ones do,
// which also drops a stray alarm event that arrives after the alarm was cleared.
export function mayRun({ paused, source }) {
  return !(paused && AUTOMATIC.has(source));
}

export async function readAuto() {
  const got = await chrome.storage.local.get(AUTO_KEY);
  return parseAuto(got[AUTO_KEY]);
}

export async function writeAuto(paused, now = Date.now()) {
  await chrome.storage.local.set({ [AUTO_KEY]: { paused: !!paused, changedAt: now } });
}

// Call `fn(auto)` whenever the flag changes, from any page or the worker.
export function onAutoChange(fn) {
  const listener = (changes, area) => {
    if (area === 'local' && changes[AUTO_KEY]) fn(parseAuto(changes[AUTO_KEY].newValue));
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

// Ask the worker to pause or resume (it writes the flag, fixes the alarm and, on resume, fetches once).
export function setAutoUpdate(paused) {
  return chrome.runtime.sendMessage({ type: 'cu:set-auto', paused: !!paused });
}
