// Service worker: keeps the 5-minute alarm, runs the collector, owns the database.
import { createClient } from '../collector/client.js';
import { runCollection } from '../collector/collect.js';
import { loadSql, openDatabase } from '../db/sqlite.js';
import { opfsStore } from '../db/stores.js';
import { rawText } from '../shared/raw.js';
import { API_ORIGIN, ALARM_NAME, PERIOD_MINUTES } from '../shared/config.js';
import { alarmAction, mayRun, readAuto, writeAuto } from '../shared/autoupdate.js';
import { RAW_PREFIX, readStatus, patchStatus, signalDbChanged, statusFromRun } from '../shared/status.js';
import { installRule } from './dnr.js';

/* global __TEST_BUILD__ */
// __TEST_BUILD__ is replaced by esbuild (false in the production build), which removes the test hooks below.

const MIN_GAP_MS = 60 * 1000; // an alarm that fires twice in a row only collects once
const MANUAL_COOLDOWN_MS = 5 * 1000;

const store = opfsStore();
let sqlPromise = null;

async function getSql() {
  if (!sqlPromise) {
    sqlPromise = fetch(chrome.runtime.getURL('sql-wasm.wasm'))
      .then((r) => r.arrayBuffer())
      .then((buf) => loadSql(buf));
  }
  return sqlPromise;
}

// Make the alarm match the switch: present while running, absent while paused. Returns `paused`.
async function alignAlarm() {
  const { paused } = await readAuto();
  const alarm = await chrome.alarms.get(ALARM_NAME);
  const action = alarmAction({ paused, alarm, periodMinutes: PERIOD_MINUTES });
  if (action === 'create') await chrome.alarms.create(ALARM_NAME, { periodInMinutes: PERIOD_MINUTES, delayInMinutes: PERIOD_MINUTES });
  else if (action === 'clear') await chrome.alarms.clear(ALARM_NAME);
  return paused;
}

async function saveRaw(endpointId, json) {
  await chrome.storage.local.set({ [RAW_PREFIX + endpointId]: { at: Date.now(), text: rawText(json) } });
}

async function runLocked(source, opts) {
  const SQL = await getSql();
  const prev = await readStatus();
  const now = opts.now ?? Date.now();
  if (!opts.force) {
    if (source === 'alarm' && prev.skipTicks > 0) {
      await patchStatus({ skipTicks: prev.skipTicks - 1 });
      return { skipped: 'backoff' };
    }
    if (source === 'manual' && prev.lastAttemptAt && Date.now() - prev.lastAttemptAt < MANUAL_COOLDOWN_MS) {
      return { skipped: 'cooldown' };
    }
  }
  await patchStatus({ running: true });
  let db;
  try {
    await installRule().catch(() => {}); // rule is idempotent; a failure shows up as 401/HTML in Diagnostics
    ({ db } = await openDatabase(store, SQL));
    const client = createClient({ origin: API_ORIGIN });
    const summary = await runCollection({
      client, db, now, source, saveRaw,
      minGapMs: source === 'alarm' && !opts.force ? MIN_GAP_MS : 0,
    });
    if (!summary.skipped) {
      await store.save(db.export());
      await signalDbChanged({ snapshotId: summary.snapshotId });
    }
    await patchStatus({ ...statusFromRun(prev, summary, Date.now()), running: false });
    return summary;
  } catch (err) {
    const failures = prev.consecutiveFailures + 1;
    await patchStatus({
      state: 'error', running: false, lastAttemptAt: Date.now(), consecutiveFailures: failures,
      lastError: { endpoint: 'collector', errorClass: 'internal', text: String((err && err.message) || err).slice(0, 200) },
    });
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    if (db) db.close();
  }
}

// Only one run at a time, across worker restarts (Web Locks).
function run(source, opts = {}) {
  return navigator.locks.request('cursor-usage-run', { ifAvailable: true }, async (lock) => {
    if (!lock) return { skipped: 'busy' };
    return runLocked(source, opts);
  });
}

// Automatic starts (install, browser start, alarm) obey the switch; a paused install/startup
// neither re-creates the alarm nor fetches, and an alarm event that still arrives is dropped.
function autoStart(source) {
  alignAlarm().then((paused) => { if (mayRun({ paused, source })) run(source); }).catch(() => {});
}
chrome.runtime.onInstalled.addListener(() => autoStart('install'));
chrome.runtime.onStartup.addListener(() => autoStart('startup'));
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== ALARM_NAME) return;
  readAuto().then(({ paused }) => {
    if (mayRun({ paused, source: 'alarm' })) run('alarm');
    else chrome.alarms.clear(ALARM_NAME);
  }).catch(() => {});
});

async function setAuto(paused) {
  const before = await readAuto();
  await writeAuto(paused);
  await alignAlarm();
  if (!paused && before.paused) run('resume', { force: true }); // resuming fetches once right away
  return { paused };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg) return false;
  if (msg.type === 'cu:fetch-now') {
    run('manual').then((r) => sendResponse({ ok: true, result: r }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'cu:set-auto') {
    setAuto(!!msg.paused).then((r) => sendResponse({ ok: true, ...r }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (__TEST_BUILD__ && msg.type === 'cu:test-run') {
    run('test', { force: true, now: msg.now }).then((r) => sendResponse({ ok: true, result: r }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (__TEST_BUILD__ && msg.type === 'cu:test-reset') {
    Promise.all([store.clear(), chrome.storage.local.clear()]).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});

// Also make the alarm match the switch whenever the worker starts for another reason.
alignAlarm().catch(() => {});
