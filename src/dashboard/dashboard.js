import { S, htmlLang, onLocaleChange, readLocale, writeLocale } from '../i18n.js';
import { h, clear } from '../shared/dom.js';
import { langSwitch } from '../shared/langswitch.js';
import { dashboardData } from '../db/queries.js';
import { openReadOnlyDb, onCollectorUpdate, fetchNow, store } from '../shared/ext.js';
import { readStatus, RAW_PREFIX } from '../shared/status.js';
import { deriveView } from './view.js';
import { ago, dateFull, dateTimeFull } from '../shared/format.js';
import { RULE_ID } from '../background/dnr.js';
import { onAutoChange, readAuto, setAutoUpdate } from '../shared/autoupdate.js';
import {
  overview, poolTrendSection, teamSection, dailyUsage, trend, modelsSection, extraSection, breakdown, eventsSection, cyclesSection, planSection, moreSection,
  diagnosticsSection, databaseSection, download,
} from './sections.js';

const main = document.getElementById('main');
const toolsEl = document.getElementById('top-tools');
const navEl = document.getElementById('nav');
const titleEl = document.getElementById('page-title');

const ui = { cycleStart: null, model: '', kind: '', minDollars: '', limit: 100, dnrText: '', trendRange: 'today', modelRange: 'cycle' };
let data = null;
let status = null;
let auto = { paused: false };
let lastRender = 0;
let dirty = false;
let busy = false;

function sections() {
  return [
    ['overview', S.nav.overview], ['ptrend', S.nav.ptrend], ['team', S.nav.team], ['daily', S.nav.daily], ['trend', S.nav.trend], ['models', S.nav.models], ['extra', S.nav.extra], ['breakdown', S.nav.breakdown],
    ['events', S.nav.events], ['cycles', S.nav.cycles], ['plan', S.nav.plan], ['more', S.nav.more], ['diagnostics', S.nav.diagnostics], ['database', S.nav.database],
  ];
}

function applyPageLocale() {
  document.documentElement.lang = htmlLang();
  document.title = S.dash.title;
  titleEl.textContent = S.dash.title;
  navEl.setAttribute('aria-label', S.nav.aria);
}

function emptyData() {
  return { empty: true, cycles: [], fetchLog: [], planHistory: [], limitsHistory: [], extras: {}, counts: {} };
}

async function loadData() {
  let db = null;
  try {
    db = await openReadOnlyDb();
    return db ? dashboardData(db, ui.cycleStart, Date.now()) : emptyData();
  } finally {
    if (db) db.close();
  }
}

function statusText() {
  if (!status) return '';
  if (status.running || busy) return S.status.running;
  if (status.state === 'signed_out') return S.status.signedOut;
  if (status.state === 'error') return status.lastError ? S.status.lastError(status.lastError.endpoint, status.lastError.text || status.lastError.errorClass) : S.status.error;
  if (status.state === 'ok') return status.failedEndpoints.length ? S.status.partial(status.failedEndpoints.length) : S.status.ok;
  return '';
}

function banner() {
  if (!status) return null;
  if (status.state === 'signed_out') return h('div', { class: 'banner', role: 'status' }, h('strong', null, S.status.signedOut), h('span', null, S.status.signedOutHint));
  if (status.state === 'error') return h('div', { class: 'banner error', role: 'status' }, h('strong', null, S.status.error), h('span', null, statusText()));
  if (status.state === 'ok' && status.failedEndpoints.length) return h('div', { class: 'banner', role: 'status' }, h('strong', null, S.status.partial(status.failedEndpoints.length)), h('span', null, status.failedEndpoints.join(S.punct.list)));
  return null;
}

async function doFetch() {
  if (busy) return;
  busy = true;
  paintTools();
  const btn = document.getElementById('diag-fetch');
  if (btn) btn.disabled = true;
  try {
    await fetchNow();
  } catch {
    // reported through the status banner
  }
  busy = false;
  await refresh();
}

async function showRaw(id, box) {
  if (box.dataset.id === id && box.firstChild) {
    clear(box);
    delete box.dataset.id;
    return;
  }
  const got = await chrome.storage.local.get(RAW_PREFIX + id);
  const raw = got[RAW_PREFIX + id];
  clear(box);
  box.dataset.id = id;
  if (!raw) {
    box.append(h('p', { class: 'muted' }, S.diag.noRaw));
    return;
  }
  box.append(h('h3', null, S.diag.rawTitle(S.diag.endpoints[id] || id, dateTimeFull(raw.at))), h('pre', { class: 'raw', tabindex: 0 }, raw.text));
}

async function exportDb() {
  try {
    const [newest] = await store.loadAll();
    if (!newest) throw new Error(S.noData);
    download(S.db.exportName(dateFull(Date.now())), newest, 'application/vnd.sqlite3');
  } catch (err) {
    const el = document.getElementById('db-export');
    if (el) el.after(h('span', { class: 'toast' }, ` ${S.punct.pair(S.db.exportFailed, (err && err.message) || err)}`));
  }
}

function selectCycle(start) {
  ui.cycleStart = start;
  ui.limit = 100;
  refresh();
}

let togglingAuto = false;
async function toggleAuto() {
  if (togglingAuto) return;
  togglingAuto = true;
  paintTools();
  try {
    await setAutoUpdate(!auto.paused);
  } catch {
    // the storage listener below repaints with whatever state the worker ended up in
  }
  togglingAuto = false;
  await refresh();
}

function paintTools() {
  clear(toolsEl);
  const now = Date.now();
  if (data && data.cycles.length) {
    toolsEl.append(h('label', null, S.dash.cycle, h('select', { id: 'cycle-select', onChange: (ev) => selectCycle(Number(ev.target.value)) },
      data.cycles.map((c, i) => h('option', { value: c.cycle_start, selected: data.cycle && c.cycle_start === data.cycle.cycle_start },
        `${dateFull(c.cycle_start)} – ${c.cycle_end ? dateFull(c.cycle_end) : '…'}${i === 0 ? S.dash.currentCycle : ''}`)))));
  }
  const last = status && status.lastSuccessAt;
  toolsEl.append(h('span', { class: auto.paused ? 'pill warn' : 'pill', id: 'auto-state' }, auto.paused ? S.auto.paused : S.auto.running));
  toolsEl.append(h('button', { class: 'btn', type: 'button', id: 'auto-toggle', onClick: toggleAuto, disabled: togglingAuto }, auto.paused ? S.auto.resume : S.auto.pause));
  toolsEl.append(h('span', { class: 'muted', id: 'last-update' }, `${S.dash.lastUpdate} ${last ? ago(last, now) : S.time.never}`));
  toolsEl.append(h('button', { class: 'btn primary', type: 'button', id: 'fetch-now', onClick: doFetch, disabled: busy || (status && status.running) }, busy ? S.dash.fetching : S.dash.fetchNow));
  toolsEl.append(langSwitch((id) => writeLocale(id)));
}

function paintNav(hasData) {
  clear(navEl);
  navEl.setAttribute('aria-label', S.nav.aria);
  for (const [id, label] of sections()) {
    if (!hasData && !['diagnostics', 'database'].includes(id)) continue;
    navEl.append(h('a', { href: `#${id}` }, label));
  }
}

async function render() {
  lastRender = Date.now();
  const now = Date.now();
  const scroll = window.scrollY;
  let size = 0;
  try {
    size = await store.sizeBytes();
  } catch {
    size = 0;
  }
  try {
    const rules = await chrome.declarativeNetRequest.getDynamicRules();
    ui.dnrText = rules.some((r) => r.id === RULE_ID) ? S.diag.dnrOn : S.diag.dnrOff;
  } catch {
    ui.dnrText = S.diag.dnrOff;
  }
  applyPageLocale();
  paintTools();
  clear(main);
  const actions = { showRaw, fetchNow: doFetch, exportDb, statusText, autoText: () => (auto.paused ? S.auto.diagPaused : S.auto.diagRunning) };
  const bn = banner();
  if (bn) main.append(bn);
  if (data.empty) {
    paintNav(false);
    if (!status || status.state === 'never' || status.state === 'ok') main.append(h('div', { class: 'empty-state' }, h('strong', null, S.noData), h('span', null, S.noDataHint)));
    main.append(diagnosticsSection(data, ui, actions), databaseSection(data, { size }, actions));
    return;
  }
  const v = deriveView(data, now);
  paintNav(true);
  main.append(
    overview(v), poolTrendSection(v, ui), teamSection(v), dailyUsage(v), trend(v), modelsSection(v, ui), extraSection(v), breakdown(v), eventsSection(v, ui),
    cyclesSection(v, selectCycle), planSection(v), moreSection(v), diagnosticsSection(v, ui, actions), databaseSection(v, { size }, actions),
  );
  for (const mountChart of v.mount) mountChart();
  window.scrollTo(0, scroll);
}

async function refresh() {
  dirty = false;
  try {
    auto = await readAuto();
    status = await readStatus();
    data = await loadData();
    await render();
  } catch (err) {
    clear(main);
    main.append(h('div', { class: 'banner error', role: 'alert' }, h('strong', null, S.dash.loadFailed), h('span', null, String((err && err.message) || err))));
  }
}

onAutoChange(() => refresh());
onLocaleChange(() => refresh());
onCollectorUpdate(() => {
  if (document.visibilityState === 'visible') refresh();
  else dirty = true;
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (dirty || Date.now() - lastRender > 5 * 60 * 1000)) refresh();
});
setInterval(() => {
  const el = document.getElementById('last-update');
  if (el && status) el.textContent = `${S.dash.lastUpdate} ${status.lastSuccessAt ? ago(status.lastSuccessAt, Date.now()) : S.time.never}`;
}, 15000);

readLocale().then(() => refresh());
