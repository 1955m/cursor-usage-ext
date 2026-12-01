// Collector status kept in chrome.storage.local (so the popup can show it
// without opening the database) and the change signal in chrome.storage.session.

export const STATUS_KEY = 'status';
export const SIGNAL_KEY = 'dbSignal';
export const RAW_PREFIX = 'raw:';

export const INITIAL_STATUS = Object.freeze({
  state: 'never', // never | ok | signed_out | error
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null, // { endpoint, errorClass, text }
  failedEndpoints: [],
  consecutiveFailures: 0,
  skipTicks: 0,
  running: false,
});

export async function readStatus() {
  const got = await chrome.storage.local.get(STATUS_KEY);
  return { ...INITIAL_STATUS, ...(got[STATUS_KEY] || {}) };
}

export async function patchStatus(patch) {
  const next = { ...(await readStatus()), ...patch };
  await chrome.storage.local.set({ [STATUS_KEY]: next });
  return next;
}

export async function signalDbChanged(extra = {}) {
  try {
    await chrome.storage.session.set({ [SIGNAL_KEY]: { at: Date.now(), ...extra } });
  } catch {
    // session storage is a convenience; pages also poll
  }
}

// After a run: how many alarm ticks to skip. 0, 1, 3, 5, 5, ... so a broken
// session is retried at most every 30 minutes while the alarm keeps its 5-minute beat.
export function backoffTicks(consecutiveFailures) {
  if (consecutiveFailures <= 1) return 0;
  return Math.min(5, 2 ** (consecutiveFailures - 1) - 1);
}

// Derive the next status from a collection summary (runCollection's return value).
export function statusFromRun(prev, summary, now) {
  if (summary.skipped) return {};
  const results = summary.results || {};
  const failed = Object.entries(results).filter(([, r]) => !r.ok && r.errorClass !== 'skipped').map(([id]) => id);
  const firstBad = Object.entries(results).find(([, r]) => !r.ok && r.errorClass !== 'skipped');
  const lastError = firstBad ? { endpoint: firstBad[0], errorClass: firstBad[1].errorClass, text: firstBad[1].errorText } : null;
  if (summary.signedOut) {
    const failures = prev.consecutiveFailures + 1;
    return { state: 'signed_out', lastAttemptAt: now, lastError, failedEndpoints: failed, consecutiveFailures: failures, skipTicks: backoffTicks(failures) };
  }
  if (summary.ok) {
    return { state: 'ok', lastAttemptAt: now, lastSuccessAt: now, lastError, failedEndpoints: failed, consecutiveFailures: 0, skipTicks: 0 };
  }
  const failures = prev.consecutiveFailures + 1;
  return { state: 'error', lastAttemptAt: now, lastError, failedEndpoints: failed, consecutiveFailures: failures, skipTicks: backoffTicks(failures) };
}
