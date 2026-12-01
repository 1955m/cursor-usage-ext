import { S, htmlLang, onLocaleChange, readLocale, writeLocale } from '../i18n.js';
import { h, clear } from '../shared/dom.js';
import { langSwitch } from '../shared/langswitch.js';
import { ago, countdown, money } from '../shared/format.js';
import { daysLeft } from '../shared/aggregate.js';
import { teamPoolView } from '../shared/team.js';
import { latestText, poolsFromPopup } from '../shared/poolview.js';
import { popupData } from '../db/queries.js';
import { openReadOnlyDb, onCollectorUpdate, fetchNow } from '../shared/ext.js';
import { readStatus } from '../shared/status.js';
import { ALARM_NAME } from '../shared/config.js';
import { onAutoChange, readAuto, setAutoUpdate } from '../shared/autoupdate.js';

const app = document.getElementById('app');
const state = { auto: { paused: false }, snap: null, pools: null, today: { cents: 0, requests: 0 }, status: null, alarmAt: null, busy: false, loadError: null };
let tickers = [];

// A thin bar; an unknown percent draws an empty bar and no aria value.
function bar(label, pct) {
  const fill = h('i');
  fill.style.width = `${pct ?? 0}%`; // CSSOM, allowed by the page CSP
  return h('div', { class: 'meter', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct ?? undefined }, fill);
}

function tile(label, value, note) {
  return h('div', { class: 'tile' }, h('span', { class: 'label' }, label), h('span', { class: 'value' }, value), note ? h('span', { class: 'note' }, note) : null);
}

// The team pool: its percent, a bar, the money used and the money left.
function teamBlock(p) {
  const fill = h('i');
  fill.style.width = `${p.barPct ?? 0}%`; // CSSOM, allowed by the page CSP; an unknown pool draws an empty bar
  return h('div', { class: `pool ${p.level}`, id: 'team-pool' },
    h('div', { class: 'pool-head' }, h('span', null, S.team.label), p.note ? h('span', { class: 'pool-note' }, p.note) : null),
    h('span', { class: 'pool-pct' }, p.pctText),
    h('div', { class: 'meter', role: 'progressbar', 'aria-label': S.team.label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': p.barPct ?? undefined }, fill),
    h('div', { class: 'pool-foot' }, h('span', null, p.ofText), h('span', null, p.leftText)));
}

// One of the two main numbers: a pool's percent, its bar, the money used of its size (an estimate), and whether it is full.
function poolCard(c) {
  return h('div', { class: `mpool ${c.state}`, id: c.id },
    h('div', { class: 'mpool-head' }, h('span', { class: 'mpool-label' }, c.label), h('span', { class: 'mpool-state' }, c.stateText)),
    h('span', { class: 'mpool-members', title: c.hint }, c.members),
    h('span', { class: 'mpool-pct' }, c.pctText),
    bar(S.pools.barLabel(c.label), c.barPct),
    h('span', { class: c.ofText ? 'mpool-of' : 'mpool-of muted' }, c.ofText ?? c.sizeUnknownText),
    c.extraText ? h('span', { class: 'mpool-extra', title: c.sinceText }, c.extraText) : null); // the since-time of a full pool is the hover text here, and a line on the dashboard
}

// The extra (on-demand) spend of this cycle, beside the pools: it starts once a pool is full.
function extraKey(x) {
  return h('div', { class: 'extra-row', id: 'extra-key' },
    h('div', { class: 'extra-main' },
      h('span', { class: 'label' }, S.pools.extraTitle),
      h('span', { class: 'value' }, x.valueText)),
    h('div', { class: 'extra-note' },
      h('span', null, x.hint),
      ...x.parts.map((p) => h('strong', { class: 'extra-part', 'data-pool': p.which }, p.text))));
}

// The newest event: which model, which pool, when (the relative time keeps counting).
function latestLine(latest) {
  const el = h('div', { class: 'latest', id: 'latest-use', title: latest ? latest.whenFull : null },
    h('span', { class: 'label' }, S.pools.latest), h('span', { class: 'latest-text' }, latestText(latest, Date.now())));
  tickers.push(() => { el.querySelector('.latest-text').textContent = latestText(latest, Date.now()); });
  return el;
}

// The blended included usage, after the two pools: both pools together, never the "$20".
function blendedBlock(b) {
  return h('div', { class: 'blend', id: 'blended', title: b.hint },
    h('div', { class: 'blend-head' }, h('span', { class: 'label' }, b.label), h('span', { class: 'blend-pct' }, b.pctText)),
    bar(b.label, b.barPct),
    h('div', { class: 'blend-foot' }, b.ofText ? h('span', null, b.ofText) : null, b.bonusText ? h('span', null, b.bonusText) : null,
      b.planName ? h('span', { class: 'blend-plan', id: 'plan-line', title: b.planText }, b.planName) : null));
}

function projectionTile(proj) {
  const known = proj.some((p) => p.pct != null || p.full);
  return h('div', { class: 'tile', id: 'projection' },
    h('span', { class: 'label' }, S.popup.projection),
    known
      ? h('div', { class: 'proj' }, proj.map((p) => h('span', { class: 'proj-row', 'data-pool': p.which, title: p.fullText }, h('span', null, p.short), h('strong', null, p.text))))
      : h('span', { class: 'value' }, S.popup.projectionNone),
    known ? null : h('span', { class: 'note' }, S.popup.projectionTooEarly));
}

function banner() {
  const st = state.status;
  if (!st) return null;
  if (st.state === 'signed_out') return h('div', { class: 'banner', role: 'status' }, h('strong', null, S.status.signedOut), h('span', null, S.status.signedOutHint));
  if (st.state === 'error') {
    const e = st.lastError;
    return h('div', { class: 'banner error', role: 'status' }, h('strong', null, S.status.error), h('span', null, e ? S.status.lastError(e.endpoint, e.text || e.errorClass) : S.status.errorHint));
  }
  if (st.state === 'ok' && st.failedEndpoints.length) return h('div', { class: 'banner', role: 'status' }, h('strong', null, S.status.partial(st.failedEndpoints.length)), h('span', null, st.failedEndpoints.join(S.punct.list)));
  return null;
}

function autoToggle() {
  const paused = state.auto.paused;
  return h('div', { class: 'auto-row' },
    h('div', { class: 'auto-info' },
      h('span', { class: paused ? 'auto-state paused' : 'auto-state' }, paused ? S.auto.pausedShort : S.auto.running)),
    h('button', { class: 'btn small', type: 'button', id: 'auto-toggle', onClick: toggleAuto, disabled: state.togglingAuto }, paused ? S.auto.resume : S.auto.pause));
}

async function toggleAuto() {
  state.togglingAuto = true;
  paint();
  try {
    await setAutoUpdate(!state.auto.paused);
  } catch {
    // the storage listener shows whatever state the worker ended up in
  }
  state.togglingAuto = false;
  await load();
}

function view() {
  tickers = [];
  const now = Date.now();
  const snap = state.snap;
  const frag = [];
  const fetchBtn = h('button', { class: 'btn primary', type: 'button', onClick: doFetch, disabled: state.busy || (state.status && state.status.running) }, state.busy ? S.popup.fetching : S.popup.fetchNow);
  const dashBtn = h('button', { class: 'btn', type: 'button', onClick: openDashboard }, S.popup.openDashboard);
  frag.push(h('div', { class: 'head' }, h('h1', null, S.appName), langSwitch((id) => writeLocale(id))));
  frag.push(banner());

  if (state.loadError) {
    frag.push(h('div', { class: 'banner error' }, h('strong', null, S.dash.loadFailed), h('span', null, state.loadError)));
  }
  if (!snap) {
    if (!state.status || state.status.state === 'never' || state.status.state === 'ok') {
      frag.push(h('div', { class: 'empty' }, h('strong', null, S.noData), h('span', null, S.noDataHint)));
    }
    frag.push(h('div', { class: 'actions' }, fetchBtn, dashBtn));
    frag.push(autoToggle());
    return frag;
  }

  const pv = poolsFromPopup({ snapshot: snap, pools: state.pools }, now);
  frag.push(h('div', { class: 'mpools' }, pv.cards.map(poolCard)));
  frag.push(extraKey(pv.extra));
  frag.push(latestLine(pv.latest));
  if (pv.changeNote) frag.push(h('p', { class: 'pool-change', id: 'pool-change' }, pv.changeNote));
  frag.push(teamBlock(teamPoolView(snap)));
  frag.push(blendedBlock(pv.blended));

  const left = daysLeft(snap.cycle_end, now);
  frag.push(h('div', { class: 'grid' },
    tile(S.popup.today, money(state.today.cents), S.popup.requests(state.today.requests)),
    tile(S.popup.cycleLeft, left == null ? '—' : left === 0 ? S.popup.cycleEnded : S.popup.daysUnit(left)),
    projectionTile(pv.projection)));

  const agoEl = h('span', null);
  const nextEl = h('span', { id: 'next-update', class: state.auto.paused ? 'paused' : '' });
  const tickTime = () => {
    const t = Date.now();
    agoEl.textContent = `${S.popup.lastUpdate} ${ago(snap.taken_at, t)}`;
    if (state.auto.paused) nextEl.textContent = S.popup.autoPaused;
    else nextEl.textContent = state.alarmAt ? `${S.popup.nextUpdate} ${state.alarmAt - t > 0 ? S.popup.nextIn(countdown(state.alarmAt - t)) : S.popup.nextSoon}` : '';
  };
  tickTime();
  tickers.push(tickTime);
  frag.push(h('div', { class: 'timing' }, agoEl, nextEl));
  frag.push(h('div', { class: 'actions' }, fetchBtn, dashBtn));
  frag.push(autoToggle());
  return frag;
}

function applyPageLocale() {
  document.documentElement.lang = htmlLang();
  document.title = S.appName;
}

function paint() {
  applyPageLocale();
  const active = document.activeElement && document.activeElement.textContent;
  clear(app);
  app.append(...view().filter(Boolean));
  if (active) {
    for (const b of app.querySelectorAll('button')) if (b.textContent === active) b.focus();
  }
}

async function load() {
  state.auto = await readAuto();
  state.status = await readStatus();
  const alarm = await chrome.alarms.get(ALARM_NAME);
  state.alarmAt = alarm ? alarm.scheduledTime : null;
  state.loadError = null;
  let db = null;
  try {
    db = await openReadOnlyDb();
    if (db) {
      const d = popupData(db, Date.now());
      state.snap = d.snapshot;
      state.pools = d.pools;
      state.today = d.today;
    } else {
      state.snap = null;
      state.pools = null;
    }
  } catch (err) {
    state.loadError = String((err && err.message) || err);
  } finally {
    if (db) db.close();
  }
  paint();
}

async function doFetch() {
  state.busy = true;
  paint();
  try {
    await fetchNow();
  } catch {
    // the status banner reports what went wrong
  }
  state.busy = false;
  await load();
}

function openDashboard() {
  chrome.runtime.openOptionsPage(); // the options page is the dashboard; opens (or focuses) its tab
  window.close();
}

setInterval(() => tickers.forEach((fn) => fn()), 1000);
onCollectorUpdate(() => load());
onAutoChange(() => load());
onLocaleChange(() => load());
readLocale().then(() => load());
