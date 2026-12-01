// Dashboard sections. Each function takes the derived view model `v` (see
// derive() in dashboard.js) and returns a <section>; charts are mounted by the
// caller after everything is in the page (they need a measured width).
import { S } from '../i18n.js';
import { h, clear } from '../shared/dom.js';
import { drawBars, drawLines, drawShareBar, legend, mountChart } from '../shared/charts.js';
import { DAY_MS, dailyByModel, hourlyByModel, kindBucket, modelShares, startOfDay, toCsv } from '../shared/aggregate.js';
import { bytes, compact, dateFull, dateKeyLabel, dateTime, dateTimeFull, integer, money, moneyAxis, percent, timeOfDay } from '../shared/format.js';
import { DB_SIZE_WARN_BYTES } from '../shared/config.js';
import { teamPoolView } from '../shared/team.js';
import { basisChanges, blendedSizeCents, planFactsOf, poolOfModel, poolTotals, POOLS } from '../shared/pools.js';
import { latestText, poolMoney, poolsFromDashboard } from '../shared/poolview.js';
import { extraLine, poolTrend, teamPoolLine, trendLines } from './chartdata.js';
import { ENDPOINT_IDS } from '../collector/endpoints.js';

const section = (id, title, caption, ...children) =>
  h('section', { class: 'card', id, 'aria-labelledby': `${id}-h` },
    h('h2', { id: `${id}-h` }, title),
    caption ? h('p', { class: 'caption' }, caption) : null,
    ...children);

const kvList = (pairs) => h('dl', { class: 'kv' }, pairs.filter(Boolean).flatMap(([k, val]) => [h('dt', null, k), h('dd', null, val)]));

const th = (text, right) => h('th', { class: right ? 'r' : '', scope: 'col' }, text);
const td = (content, right) => h('td', { class: right ? 'r num' : '' }, content);

export function table(headers, rows, foot, { auto = false } = {}) {
  return h('div', { class: auto ? 'table-wrap auto' : 'table-wrap' },
    h('table', null,
      h('thead', null, h('tr', null, headers.map(([text, right]) => th(text, right)))),
      h('tbody', null, rows),
      foot ? h('tfoot', null, foot) : null));
}

export function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function chartBox(v, draw, label, id) {
  const box = h('div', { 'aria-label': label, 'data-chart': id });
  v.mount.push(() => mountChart(box, draw));
  return box;
}

const swatch = (cls) => h('span', { class: `swatch c${cls}`, 'aria-hidden': 'true' });

function stat(label, value, sub, extra) {
  return h('div', { class: 'stat' }, h('span', { class: 'label' }, label), h('span', { class: 'value' }, value), sub ? h('span', { class: 'sub' }, sub) : null, extra);
}

// A bar for a percent; an unknown percent draws an empty bar and no aria value (the text says —).
function meter(pct, label) {
  const shown = pct == null ? null : Math.min(100, Math.max(0, pct));
  const fill = h('i');
  fill.style.width = `${shown ?? 0}%`;
  return h('div', { class: 'meter', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': shown ?? undefined }, fill);
}

/* ---------------------------------------------------------------- overview */
// The pool's bar. An unknown pool gets an empty bar and no aria value; the text already says —.
function poolBar(shown) {
  const fill = h('i');
  fill.style.width = `${shown ?? 0}%`;
  return h('div', { class: 'meter', role: 'progressbar', 'aria-label': S.team.label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': shown ?? undefined }, fill);
}

// The team pool card. Colour and note follow teamPoolView().
function poolCard(p) {
  return h('div', { class: `stat pool ${p.level}`, id: 'team-pool' },
    h('span', { class: 'label' }, S.team.label),
    h('span', { class: 'value' }, p.pctText),
    p.note ? h('span', { class: 'pool-note' }, p.note) : null,
    poolBar(p.barPct),
    h('span', { class: 'sub' }, p.ofText),
    h('span', { class: 'sub' }, p.leftText));
}

// One of the two main numbers of the overview: a pool's percent, bar, money used of its size, whether it is full, and the extra.
function modelPoolCard(c) {
  return h('div', { class: `stat mpool ${c.state}`, id: c.id },
    h('div', { class: 'mpool-head' }, h('span', { class: 'label' }, c.label), h('span', { class: 'mpool-state' }, c.stateText)),
    h('span', { class: 'value' }, c.pctText),
    meter(c.barPct, S.pools.barLabel(c.label)),
    h('span', { class: c.ofText ? 'sub' : 'sub muted' }, c.ofText ?? c.sizeUnknownText),
    c.sinceText ? h('span', { class: 'sub' }, c.sinceText) : null,
    c.extraText ? h('span', { class: 'mpool-extra' }, c.extraText) : null,
    h('span', { class: 'hint' }, c.hint));
}

// The extra (on-demand) spend, beside the pools: it starts once a pool is full, so it names the pool it came from.
function extraCard(x) {
  return h('div', { class: 'stat mpool-extra-card', id: 'extra-key' },
    h('span', { class: 'label' }, S.pools.extraTitle),
    h('span', { class: 'value' }, x.valueText),
    h('span', { class: 'sub' }, x.hint),
    ...x.parts.map((p) => h('span', { class: 'extra-part', 'data-pool': p.which }, p.text)));
}

// The newest event: model, pool, when.
function latestRow(pv, now) {
  const el = h('p', { class: 'latest', id: 'latest-use', title: pv.latest ? pv.latest.whenFull : null },
    h('span', { class: 'label' }, S.pools.latest), h('strong', { class: 'latest-text' }, latestText(pv.latest, now)));
  return el;
}

// The blended included usage and the plan: after the two pools, with the money of both pools together.
function blendedCard(b) {
  return h('div', { class: 'stat', id: 'blended' },
    h('span', { class: 'label' }, b.label),
    h('span', { class: 'value' }, b.pctText),
    meter(b.barPct, b.label),
    b.ofText ? h('span', { class: 'sub' }, b.ofText) : null,
    b.bonusText ? h('span', { class: 'sub' }, b.bonusText) : null,
    b.planText ? h('span', { class: 'sub', id: 'plan-line' }, b.planText) : null,
    h('span', { class: 'hint' }, b.hint));
}

function projectionCard(pv) {
  const known = pv.projection.some((p) => p.pct != null || p.full);
  return h('div', { class: 'stat', id: 'projection' },
    h('span', { class: 'label' }, S.cards.projection),
    known
      ? h('div', { class: 'proj' }, pv.projection.map((p) => h('div', { class: 'proj-row', 'data-pool': p.which },
        h('span', null, p.short), h('strong', null, p.text), p.fullText ? h('span', { class: 'sub' }, p.fullText) : null)))
      : h('span', { class: 'value' }, S.cards.projectionNA),
    h('span', { class: 'sub' }, S.cards.projectionSub));
}

export function overview(v) {
  const { snap, cycle, now } = v;
  const pv = poolsFromDashboard(v);
  const covered = snap.total_spend_cents ?? snap.plan_total_cents ?? snap.plan_used_cents;
  const elapsedDays = Math.max(1, Math.min(now, cycle.cycle_end ?? now) - cycle.cycle_start) / DAY_MS;
  const left = v.daysLeft;
  const cards = [
    poolCard(teamPoolView(snap)),
    blendedCard(pv.blended),
    stat(S.cards.covered, money(covered), snap.bonus_spend_cents > 0 ? S.cards.coveredSub(money(snap.bonus_spend_cents)) : null),
    v.isCurrent ? stat(S.cards.today, money(v.today.cents), S.cards.todaySub(v.today.requests)) : null,
    stat(S.cards.cycleSpend, money(v.totals.cents), S.cards.cycleSpendSub(integer(v.totals.requests))),
    stat(S.cards.dailyAvg, money(v.totals.cents / elapsedDays), S.cards.dailyAvgSub),
    v.isCurrent ? stat(S.cards.daysLeft, left == null ? '—' : S.cards.daysUnit(left), cycle.cycle_end ? S.cards.daysLeftSub(dateFull(cycle.cycle_end)) : null) : null,
    v.isCurrent ? projectionCard(pv) : null,
  ].filter(Boolean);
  const apiText = [snap.auto_message, snap.display_message, snap.bonus_tooltip].filter(Boolean);
  return section('overview', S.nav.overview, null,
    h('div', { class: 'keys3' }, pv.cards.map(modelPoolCard), extraCard(pv.extra)),
    latestRow(pv, now),
    pv.changeNote ? h('p', { class: 'caption', id: 'pool-change' }, pv.changeNote) : null,
    h('p', { class: 'caption' }, S.pools.estimateNote, ' ', S.pools.clampNote),
    h('div', { class: 'cards' }, cards),
    apiText.length ? h('details', { class: 'api-text' }, h('summary', null, S.pools.apiMessages), ...apiText.map((t) => h('p', { class: 'api-msg' }, t))) : null);
}

/* ------------------------------------------------------------ team pool chart */
// The team pool's used amount over the billing cycle, against the latest hard limit. Only stored readings
// are drawn (since the install, like the percent), and a reading without the pool is skipped, never 0.
export function teamSection(v) {
  const { points, since, limit } = teamPoolLine(v);
  if (!points.length) return section('team', S.team.title, S.team.caption, h('p', { class: 'muted' }, S.team.none));
  const series = [{ name: S.team.series, cls: 1, points, area: true }];
  const refs = limit != null ? [{ y: limit }] : [];
  const items = [{ cls: 1, label: S.team.series }];
  if (refs.length) items.push({ kind: 'dash', cls: '', label: `${S.team.limit} ${money(limit)}` });
  return section('team', S.team.title, S.team.caption,
    legend(items),
    since != null ? h('p', { class: 'caption', id: 'team-since' }, S.team.since(dateFull(since))) : null,
    chartBox(v, (width) => drawLines({
      width, height: 200, series, refs, xDomain: v.range.domain, xFormat: (x) => dateTime(x), xLabelFormat: (x) => dateKeyLabel(x),
      yFormat: moneyAxis, valueFormat: (c) => money(c), ariaLabel: S.team.chartLabel,
      noDataBefore: since, noDataLabel: since != null ? S.team.since(dateKeyLabel(since)) : null,
    }), S.team.chartLabel, 'team'));
}

/* --------------------------------------------------------------- daily bars */
export function dailyUsage(v) {
  const { slots, snap, cycle } = v;
  const cycleDays = Math.max(1, Math.round(((cycle.cycle_end ?? v.now) - cycle.cycle_start) / DAY_MS));
  const size = blendedSizeCents(snap); // both pools together, derived from the readings; never the API's old per-seat limit
  const pace = size != null ? size / cycleDays : null;
  const bars = slots.map((d) => ({
    key: d.key,
    future: d.future,
    label: dateKeyLabel(d.ts),
    title: dateFull(d.ts),
    aria: S.daily.barLabel(dateFull(d.ts), money(d.cents), d.requests),
    segments: [{ value: d.coveredCents, cls: 1 }, { value: d.extraCents, cls: 2 }, { value: d.otherCents, cls: 'other' }],
    tip: [
      { cls: 1, label: S.breakdown.covered, value: money(d.coveredCents) },
      { cls: 2, label: S.breakdown.extra, value: money(d.extraCents) },
      d.otherCents > 0 ? { cls: 'other', label: S.models.other, value: money(d.otherCents) } : null,
      { cls: 'other', label: S.breakdown.requests, value: integer(d.requests) },
    ].filter(Boolean),
  }));
  const items = [
    { cls: 1, label: S.breakdown.covered },
    { cls: 2, label: S.breakdown.extra },
  ];
  if (slots.some((d) => d.otherCents > 0)) items.push({ cls: 'other', label: S.models.other });
  if (pace != null) items.push({ kind: 'dash', cls: '', label: `${S.daily.paceLine} ${money(pace)}` });
  const body = slots.length
    ? [legend(items), chartBox(v, (width) => drawBars({ width, bars, yFormat: moneyAxis, ref: pace != null ? { value: pace } : null, ariaLabel: S.daily.chartLabel(slots.length, money(v.totals.cents)) }), S.daily.chartLabel(slots.length, money(v.totals.cents)), 'daily')]
    : [h('p', { class: 'muted' }, S.breakdown.empty)];
  return section('daily', S.daily.title, S.daily.caption, ...body);
}

/* ------------------------------------------------------------------ trends */
export function trend(v) {
  const { snap } = v;
  const lines = trendLines(v);
  const series = [{ name: S.trend.cumulative, cls: 1, points: lines.total, area: true }, { name: S.models.covered, cls: 3, points: lines.covered }];
  if (lines.projection) series.push({ name: S.trend.projected, cls: 2, dashed: true, points: lines.projection });
  const size = blendedSizeCents(snap); // both pools together (derived); the API's old $20 limit is not an allowance
  const refs = size != null ? [{ y: size }] : [];
  const items = [{ cls: 1, label: S.trend.cumulative }, { cls: 3, label: S.models.covered }];
  if (series.length > 2) items.push({ kind: 'dash', cls: 2, label: S.trend.projected });
  if (refs.length) items.push({ kind: 'dash', cls: '', label: `${S.trend.limit} ${poolMoney(size)}` });
  return section('trend', S.trend.title, S.trend.caption,
    legend(items),
    chartBox(v, (width) => drawLines({
      width, series, refs, xDomain: v.range.domain, xFormat: (x) => dateTime(x), xLabelFormat: (x) => dateKeyLabel(x), yFormat: moneyAxis, valueFormat: (c) => money(c), ariaLabel: S.trend.chartLabel,
    }), S.trend.chartLabel, 'trend'));
}

/* ----------------------------------------------------------- pool trend (5 min) */
// Two small tabs (today / this cycle). The choice lives in `ui`, so it survives the repaint after every update.
function rangeTabs(current, options, label, onPick) {
  return h('div', { class: 'tabs', role: 'group', 'aria-label': label },
    options.map(([id, text]) => h('button', {
      class: id === current ? 'tab active' : 'tab', type: 'button', 'data-range': id, 'aria-pressed': id === current ? 'true' : 'false', onClick: () => onPick(id),
    }, text)));
}

// A section body that repaints itself (a range switch) without rebuilding the page. `build(box)` returns the nodes;
// `box(draw, label, id)` makes a chart box that is mounted once the body is in the page.
function liveBody(v, build) {
  const body = h('div', { class: 'live' });
  const paint = () => {
    const mounts = [];
    const box = (draw, label, id) => {
      const el = h('div', { 'aria-label': label, 'data-chart': id });
      mounts.push(() => mountChart(el, draw));
      return el;
    };
    clear(body);
    body.append(...[build(box, paint)].flat(Infinity).filter(Boolean));
    if (body.isConnected) mounts.forEach((m) => m());
    else v.mount.push(...mounts);
  };
  paint();
  return body;
}

export function poolTrendSection(v, ui) {
  const ranges = v.isCurrent ? [['today', S.ptrend.today], ['cycle', S.ptrend.cycle]] : [['cycle', S.ptrend.cycle]];
  if (!ranges.some(([id]) => id === ui.trendRange)) ui.trendRange = ranges[0][0];
  const body = liveBody(v, (box, repaint) => {
    const range = ui.trendRange;
    const t = poolTrend(v, range);
    const axis = range === 'today' ? timeOfDay : dateKeyLabel;
    const marks = t.marks.map((c) => ({
      x: c.at, label: S.ptrend.marker(dateTime(c.at)), title: S.ptrend.markerTitle(dateTime(c.at), poolMoney(c.from.total), poolMoney(c.to.total)),
    }));
    const noData = t.since != null ? S.ptrend.since(dateKeyLabel(t.since)) : null;
    const common = { xDomain: t.domain, xFormat: (x) => dateTime(x), xLabelFormat: axis, vmarks: marks, noDataBefore: t.since, noDataLabel: noData };
    const pctSeries = [{ name: S.ptrend.cursorSeries, cls: 1, points: t.cursor }, { name: S.ptrend.otherSeries, cls: 3, points: t.other }];
    const hasAny = t.cursor.length || t.other.length || t.extra.length;
    return [
      rangeTabs(range, ranges, S.ptrend.rangeLabel, (id) => { ui.trendRange = id; repaint(); }),
      !hasAny
        ? h('p', { class: 'muted', id: 'ptrend-none' }, S.ptrend.none)
        : [
          legend([{ cls: 1, label: S.ptrend.cursorSeries }, { cls: 3, label: S.ptrend.otherSeries }, ...(marks.length ? [{ kind: 'dash', cls: '', label: S.ptrend.markerLegend }] : [])]),
          t.since != null ? h('p', { class: 'caption', id: 'ptrend-since' }, S.ptrend.since(dateFull(t.since))) : null,
          h('h3', null, S.ptrend.pctTitle),
          box((width) => drawLines({
            ...common, width, height: 210, yMax: 100, series: pctSeries, yFormat: (p) => percent(p, 0), valueFormat: (p) => percent(p, 1), ariaLabel: S.ptrend.pctChartLabel,
          }), S.ptrend.pctChartLabel, 'pool-percent'),
          h('h3', null, S.ptrend.extraTitle),
          legend([{ cls: 2, label: S.ptrend.extraSeries }]),
          box((width) => drawLines({
            ...common, width, height: 160, series: [{ name: S.ptrend.extraSeries, cls: 2, points: t.extra, area: true }], yFormat: moneyAxis, valueFormat: (c) => money(c), ariaLabel: S.ptrend.extraChartLabel,
          }), S.ptrend.extraChartLabel, 'pool-extra'),
        ],
    ];
  });
  return section('ptrend', S.ptrend.title, S.ptrend.caption, body);
}

/* ------------------------------------------------------------------ models */
export function modelsSection(v, ui) {
  const auto = planFactsOf(v.planHistory && v.planHistory[0]).autoBucketModels;
  const ranges = v.isCurrent ? [['today', S.models.rangeToday], ['cycle', S.models.rangeCycle]] : [['cycle', S.models.rangeCycle]];
  if (!ranges.some(([id]) => id === ui.modelRange)) ui.modelRange = 'cycle';
  const body = liveBody(v, (box, repaint) => {
    const today = ui.modelRange === 'today';
    const dayStart = startOfDay(v.now);
    const events = today ? v.events.filter((e) => e.ts >= dayStart) : v.events;
    const shares = today ? modelShares(events) : v.shares;
    // one stacked-bar chart: hours of today, or days of the cycle
    let series;
    let bars;
    if (today) {
      const hourly = hourlyByModel(v.events, dayStart, v.now, 6);
      series = hourly.series;
      bars = hourly.hours.map((hr, hi) => ({
        key: String(hr.hour), future: hr.future, label: S.models.hourLabel(hr.hour), title: dateTime(hr.ts),
        aria: S.daily.barLabel(dateTime(hr.ts), money(hr.cents), hr.requests),
        segments: series.map((_, i) => ({ value: hourly.values[hi][i], cls: series[i] === null ? 'other' : i + 1 })),
        tip: series.map((_, i) => ({ cls: series[i] === null ? 'other' : i + 1, label: series[i] === null ? S.models.other : series[i], value: money(hourly.values[hi][i]) })).filter((r, i) => hourly.values[hi][i] > 0),
      }));
    } else {
      const daily = dailyByModel(v.events, v.slots, 6);
      series = daily.series;
      bars = v.slots.map((d, di) => ({
        key: d.key, future: d.future, label: dateKeyLabel(d.ts), title: dateFull(d.ts), aria: S.daily.barLabel(dateFull(d.ts), money(d.cents), d.requests),
        segments: series.map((_, i) => ({ value: daily.values[di][i], cls: series[i] === null ? 'other' : i + 1 })),
        tip: series.map((_, i) => ({ cls: series[i] === null ? 'other' : i + 1, label: series[i] === null ? S.models.other : series[i], value: money(daily.values[di][i]) })).filter((r, i) => daily.values[di][i] > 0),
      }));
    }
    const nameOf = (i) => (series[i] === null ? S.models.other : series[i]);
    const clsOf = (i) => (series[i] === null ? 'other' : i + 1);
    const shareBar = shares.length
      ? h('div', { class: 'shares' }, box((width) => drawShareBar({
        width, ariaLabel: S.models.shareTitle,
        shares: [...shares.slice(0, 6).map((m, i) => ({ cls: i + 1, value: m.cents })), { cls: 'other', value: shares.slice(6).reduce((sum, m) => sum + m.cents, 0) }],
      }), S.models.shareTitle, 'model-share'))
      : null;
    const poolLabel = (model) => S.pools[poolOfModel(model, auto)].label;
    const rows = shares.map((m, i) => h('tr', null,
      h('td', null, swatch(i < 6 ? i + 1 : 'other'), m.model), h('td', { class: 'pool-cell', 'data-pool': poolOfModel(m.model, auto) }, poolLabel(m.model)),
      td(integer(m.requests), true), td(compact(m.inputTokens), true), td(compact(m.outputTokens), true),
      td(`${compact(m.cacheReadTokens)} / ${compact(m.cacheWriteTokens)}`, true),
      td(money(m.cents), true), td(money(m.coveredCents), true), td(money(m.extraCents), true), td(percent(m.share * 100), true)));
    const sum = (k) => shares.reduce((acc, m) => acc + m[k], 0);
    const foot = shares.length ? h('tr', null,
      h('td', null, S.models.total), td(''), td(integer(sum('requests')), true), td(compact(sum('inputTokens')), true), td(compact(sum('outputTokens')), true),
      td(`${compact(sum('cacheReadTokens'))} / ${compact(sum('cacheWriteTokens'))}`, true), td(money(sum('cents')), true), td(money(sum('coveredCents')), true), td(money(sum('extraCents')), true), td('100%', true)) : null;
    // per pool: what each of the two pools took, and what went to extra after it was full
    const pt = poolTotals(events, auto);
    const grand = pt.cursor.cents + pt.other.cents;
    const poolRows = POOLS.map((p) => h('tr', { 'data-pool': p },
      h('td', null, S.pools[p].label), td(integer(pt[p].requests), true), td(money(pt[p].cents), true), td(money(pt[p].coveredCents), true),
      td(money(pt[p].extraCents), true), td(grand > 0 ? percent((pt[p].cents / grand) * 100) : '—', true)));
    const agg = !today && v.aggregates.length ? h('details', null,
      h('summary', null, S.models.aggTitle),
      h('p', { class: 'caption' }, S.models.aggCaption),
      table([[S.models.model], [S.models.tier, true], [S.models.inputTokens, true], [S.models.outputTokens, true], [`${S.models.cacheRead} / ${S.models.cacheWrite}`, true], [S.models.amount, true]],
        v.aggregates.map((a) => h('tr', null, h('td', null, a.model_intent), td(a.tier ?? '—', true), td(compact(a.input_tokens), true), td(compact(a.output_tokens), true),
          td(`${compact(a.cache_read_tokens)} / ${compact(a.cache_write_tokens)}`, true), td(money(a.total_cents), true))))) : null;
    const hasChart = today ? shares.length > 0 : v.slots.length && shares.length;
    return [
      rangeTabs(ui.modelRange, ranges, S.models.rangeLabel, (id) => { ui.modelRange = id; repaint(); }),
      h('p', { class: 'caption' }, today ? S.models.todayStacked : S.models.stackedCaption),
      shares.length ? legend(series.map((_, i) => ({ cls: clsOf(i), label: nameOf(i) }))) : null,
      hasChart ? box((width) => drawBars({ width, bars, yFormat: moneyAxis, ariaLabel: S.models.chartLabel }), S.models.chartLabel, 'models') : h('p', { class: 'muted' }, today ? S.models.todayEmpty : S.breakdown.empty),
      shares.length ? h('h3', null, S.models.poolTitle) : null,
      shares.length ? h('p', { class: 'caption' }, S.models.poolCaption) : null,
      shares.length ? table([[S.models.pool], [S.models.requests, true], [S.models.amount, true], [S.models.covered, true], [S.models.extra, true], [S.models.share, true]], poolRows, null, { auto: true }) : null,
      shares.length ? h('h3', null, S.models.shareTitle) : null,
      shareBar,
      shares.length ? table([[S.models.model], [S.models.pool], [S.models.requests, true], [S.models.inputTokens, true], [S.models.outputTokens, true], [`${S.models.cacheRead} / ${S.models.cacheWrite}`, true], [S.models.amount, true], [S.models.covered, true], [S.models.extra, true], [S.models.share, true]], rows, foot) : null,
      agg,
    ];
  });
  return section('models', S.models.title, null, body);
}

/* ------------------------------------------------------------------- extra */
export function extraSection(v) {
  const hasExtra = v.totals.extra > 0 || v.snapshots.some((s) => (s.ondemand_used_cents || 0) > 0);
  if (!hasExtra) return section('extra', S.extra.title, S.extra.caption, h('p', { class: 'muted' }, S.extra.none));
  // Both charts come from the usage-based events (kind USAGE_BASED), which the collector reads
  // for the whole cycle: the cumulative line has a point at the end of every day so far.
  const pts = extraLine(v);
  const bars = v.slots.map((d) => ({
    key: d.key, future: d.future,
    label: dateKeyLabel(d.ts), title: dateFull(d.ts), aria: S.daily.barLabel(dateFull(d.ts), money(d.extraCents), d.requests),
    segments: [{ value: d.extraCents, cls: 2 }], tip: [{ cls: 2, label: S.extra.daily, value: money(d.extraCents) }],
  }));
  return section('extra', S.extra.title, S.extra.caption,
    legend([{ cls: 2, label: S.extra.series }]),
    chartBox(v, (width) => drawLines({
      width, height: 200, series: [{ name: S.extra.series, cls: 2, points: pts, area: true }], xDomain: v.range.domain, xFormat: (x) => dateTime(x),
      xLabelFormat: (x) => dateKeyLabel(x), yFormat: moneyAxis, valueFormat: (c) => money(c), ariaLabel: S.extra.chartLabel,
    }), S.extra.chartLabel, 'extra'),
    h('h3', null, S.extra.daily),
    chartBox(v, (width) => drawBars({ width, height: 180, bars, yFormat: moneyAxis, ariaLabel: S.extra.dailyLabel }), S.extra.dailyLabel, 'extra-daily'));
}

/* --------------------------------------------------------------- breakdown */
export function breakdown(v) {
  const rows = v.days.map((d) => h('tr', null,
    h('td', null, dateFull(d.ts)), td(integer(d.requests), true), td(compact(d.inputTokens), true), td(compact(d.outputTokens), true),
    td(`${compact(d.cacheReadTokens)} / ${compact(d.cacheWriteTokens)}`, true), td(money(d.cents), true), td(money(d.coveredCents), true), td(money(d.extraCents), true), td(money(d.cumulativeCents), true)));
  const sum = (k) => v.days.reduce((s, d) => s + d[k], 0);
  const foot = v.days.length ? h('tr', null,
    h('td', null, S.breakdown.total), td(integer(sum('requests')), true), td(compact(sum('inputTokens')), true), td(compact(sum('outputTokens')), true),
    td(`${compact(sum('cacheReadTokens'))} / ${compact(sum('cacheWriteTokens'))}`, true), td(money(sum('cents')), true), td(money(sum('coveredCents')), true), td(money(sum('extraCents')), true), td('')) : null;
  const csv = () => {
    const header = ['date', 'requests', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'amount_usd', 'covered_usd', 'extra_usd', 'cumulative_usd'];
    const data = v.days.map((d) => [dateFull(d.ts), d.requests, d.inputTokens, d.outputTokens, d.cacheReadTokens, d.cacheWriteTokens, (d.cents / 100).toFixed(4), (d.coveredCents / 100).toFixed(4), (d.extraCents / 100).toFixed(4), (d.cumulativeCents / 100).toFixed(4)]);
    download(S.breakdown.csvName(dateFull(v.now)), `﻿${toCsv(header, data)}`, 'text/csv;charset=utf-8');
  };
  return section('breakdown', S.breakdown.title, null,
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onClick: csv, id: 'csv-daily', disabled: !v.days.length }, S.breakdown.csv)),
    v.days.length ? table([[S.breakdown.date], [S.breakdown.requests, true], [S.breakdown.tokensIn, true], [S.breakdown.tokensOut, true], [S.breakdown.cache, true], [S.breakdown.amount, true], [S.breakdown.covered, true], [S.breakdown.extra, true], [S.breakdown.cumulative, true]], rows, foot)
      : h('p', { class: 'muted' }, S.breakdown.empty));
}

/* ------------------------------------------------------------------ events */
export function kindLabel(kind) {
  const b = kindBucket(kind);
  if (b === 'covered') return S.events.covered;
  if (b === 'extra') return S.events.usageBased;
  return S.events.otherKind(kind || '—');
}

export function eventsSection(v, ui) {
  const kinds = [...new Set(v.events.map((e) => e.kind || ''))].sort();
  const body = h('div', null);
  const info = h('span', { class: 'muted' });
  const filteredEvents = () => {
    const minCents = Number(ui.minDollars || 0) * 100;
    return v.events.filter((e) => (!ui.model || e.model === ui.model) && (!ui.kind || (e.kind || '') === ui.kind) && e.charged_cents >= minCents).sort((a, b) => b.ts - a.ts);
  };
  const flagText = (e) => [e.is_headless ? S.events.headless : null, e.is_cloud_agent ? S.events.cloudAgent : null, e.is_service_account ? S.events.serviceAccount : null].filter(Boolean).join(S.punct.list);
  const paint = () => {
    const list = filteredEvents();
    const shown = list.slice(0, ui.limit);
    clear(body);
    info.textContent = S.events.shown(shown.length, list.length);
    if (!list.length) {
      body.append(h('p', { class: 'muted' }, S.events.empty));
      return;
    }
    body.append(
      h('div', { class: 'table-wrap tall' }, h('table', null,
        h('thead', null, h('tr', null, [[S.events.time], [S.events.model], [S.events.kind], [S.events.amount, true], [S.events.tokens, true], [S.events.cache, true], [S.events.flags]].map(([t, r]) => th(t, r)))),
        h('tbody', null, shown.map((e) => h('tr', null,
          h('td', null, dateTimeFull(e.ts)), h('td', null, e.model), h('td', null, kindLabel(e.kind)), td(money(e.charged_cents, { digits: e.charged_cents < 1 && e.charged_cents > 0 ? 4 : 2 }), true),
          td(e.input_tokens == null ? '—' : `${compact(e.input_tokens)} / ${compact(e.output_tokens)}`, true),
          td(e.cache_read_tokens == null ? '—' : `${compact(e.cache_read_tokens)} / ${compact(e.cache_write_tokens)}`, true),
          h('td', null, flagText(e))))))),
      shown.length < list.length ? h('div', { class: 'row gap-top' }, h('button', { class: 'btn', type: 'button', onClick: () => { ui.limit += 200; paint(); } }, S.events.more)) : null);
  };
  const select = (label, value, options, onChange, id) => h('label', null, label,
    h('select', { id, onChange: (ev) => onChange(ev.target.value) }, options.map(([val, text]) => h('option', { value: val, selected: val === value }, text))));
  const csv = () => {
    const header = ['time_iso', 'model', 'kind', 'amount_usd', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'chargeable', 'headless'];
    const data = filteredEvents().map((e) => [new Date(e.ts).toISOString(), e.model, e.kind, (e.charged_cents / 100).toFixed(4), e.input_tokens, e.output_tokens, e.cache_read_tokens, e.cache_write_tokens, e.is_chargeable, e.is_headless]);
    download(S.events.csvName(dateFull(v.now)), `﻿${toCsv(header, data)}`, 'text/csv;charset=utf-8');
  };
  const filters = h('div', { class: 'filters' },
    select(S.events.filterModel, ui.model, [['', S.events.filterAll], ...[...new Set(v.events.map((e) => e.model))].sort().map((m) => [m, m])], (val) => { ui.model = val; ui.limit = 100; paint(); }, 'f-model'),
    select(S.events.filterKind, ui.kind, [['', S.events.filterAll], ...kinds.map((k) => [k, kindLabel(k)])], (val) => { ui.kind = val; ui.limit = 100; paint(); }, 'f-kind'),
    h('label', null, S.events.filterText, h('input', { type: 'number', min: 0, step: 0.01, value: ui.minDollars, id: 'f-min', onInput: (ev) => { ui.minDollars = ev.target.value; ui.limit = 100; paint(); } })),
    h('button', { class: 'btn', type: 'button', onClick: csv, id: 'csv-events' }, S.events.csv),
    info);
  paint();
  return section('events', S.events.title, null, filters, body);
}

/* ------------------------------------------------------------------ cycles */
export function cyclesSection(v, onSelect) {
  const rows = v.cycles.map((c, i) => h('tr', null,
    h('td', null, `${dateFull(c.cycle_start)} – ${c.cycle_end ? dateFull(c.cycle_end) : '…'}`, i === 0 ? ` ${S.dash.currentCycle}` : ''),
    td(percent(c.last_pct_total), true), td(money(c.last_total_spend_cents), true), td(money(c.last_ondemand_used_cents), true),
    td(integer(c.event_count), true), td(money(c.event_cents), true), td(integer(c.snapshot_count), true),
    h('td', null, dateTime(c.first_seen)), h('td', null, dateTime(c.last_seen)),
    h('td', null, c.cycle_start === v.cycle.cycle_start ? h('span', { class: 'pill' }, S.cycles.viewing) : h('button', { class: 'btn', type: 'button', onClick: () => onSelect(c.cycle_start) }, S.cycles.view))));
  return section('cycles', S.cycles.title, S.cycles.note,
    table([[S.cycles.range], [S.cycles.pct, true], [S.cycles.covered, true], [S.cycles.extra, true], [S.cycles.events, true], [S.cycles.eventAmount, true], [S.cycles.snapshots, true], [S.cycles.firstSeen], [S.cycles.lastSeen], ['']], rows));
}

/* -------------------------------------------------------------------- plan */
const yn = (x) => (x == null ? '—' : x ? S.plan.yes : S.plan.no);

export function planSection(v) {
  const plan = v.planHistory[0];
  const snap = v.snap;
  const size = blendedSizeCents(snap);
  const extras = plan && plan.extra_json ? JSON.parse(plan.extra_json) : {};
  const pairs = [
    [S.plan.plan, plan?.plan_name ?? '—'], [S.plan.price, plan?.price ?? '—'], [S.plan.period, plan?.included_usage_period ?? '—'],
    [S.plan.membership, [plan?.membership_type, plan?.team_membership_type].filter(Boolean).join(' / ') || '—'],
    [S.plan.subscription, plan?.subscription_status ?? '—'], [S.plan.pricing, plan?.pricing_strategy ?? '—'],
    [S.plan.seats, plan?.seats == null ? '—' : `${plan.seats}${plan.purchased_seats != null ? S.punct.paren(plan.purchased_seats) : ''}`],
    [S.plan.quota, plan?.request_quota_per_seat ?? '—'], [S.plan.yearly, yn(plan?.is_yearly)], [S.plan.paymentFailed, yn(plan?.last_payment_failed)],
    [S.plan.pendingCancel, plan?.pending_cancellation ?? S.plan.none], [S.plan.balance, money(plan?.customer_balance_cents)],
  ];
  const limits = [
    [S.plan.hardLimit, money(snap.hard_limit_cents)],
    [S.pools.cursorSize, snap.pool_cursor_cents != null ? S.pools.approx(poolMoney(snap.pool_cursor_cents)) : '—'],
    [S.pools.otherSize, snap.pool_other_cents != null ? S.pools.approx(poolMoney(snap.pool_other_cents)) : '—'],
    [S.pools.sizeTotal, size != null ? S.pools.approx(poolMoney(size)) : '—'],
    [S.plan.ondemandLimit, snap.ondemand_limit_cents == null ? S.plan.unlimited : money(snap.ondemand_limit_cents)],
    [S.plan.teamOndemand, `${money(snap.team_ondemand_used_cents)} / ${snap.team_ondemand_limit_cents == null ? S.plan.unlimited : money(snap.team_ondemand_limit_cents)}`],
    [S.punct.pair(S.plan.pooled, S.plan.pooledUsed), money(snap.pooled_used_cents)],
    [S.punct.pair(S.plan.pooled, S.plan.pooledLimit), money(snap.pooled_limit_cents)],
    [S.punct.pair(S.plan.pooled, S.plan.pooledRemaining), money(snap.pooled_remaining_cents)],
  ];
  const hist = v.limitsHistory.length > 1 || v.planHistory.length > 1
    ? [
      h('h3', null, S.plan.history),
      table([[S.plan.changedAt], [S.plan.hardLimit, true], [S.plan.ondemandLimit, true], [S.plan.pooledLimit, true]],
        v.limitsHistory.map((l) => h('tr', null, h('td', null, dateTimeFull(l.at)), td(money(l.hard_limit_cents), true),
          td(l.ondemand_limit_cents == null ? S.plan.unlimited : money(l.ondemand_limit_cents), true), td(money(l.pooled_limit_cents), true)))),
      table([[S.plan.changedAt], [S.plan.plan], [S.plan.price], [S.plan.membership], [S.plan.seats, true]],
        v.planHistory.map((p) => h('tr', null, h('td', null, dateTimeFull(p.at)), h('td', null, p.plan_name ?? '—'), h('td', null, p.price ?? '—'), h('td', null, p.membership_type ?? '—'), td(p.seats ?? '—', true)))),
    ] : [];
  const autoModels = extras.autoBucketModels && extras.autoBucketModels.length ? [h('h3', null, S.plan.autoModels), h('p', { class: 'muted' }, extras.autoBucketModels.join(S.punct.list))] : [];
  // where the stored pool size changed (a plan upgrade), from the readings
  const changes = basisChanges(v.snapshots);
  const sizeHist = changes.length
    ? [
      h('h3', null, S.pools.sizeHistory),
      table([[S.plan.changedAt], [S.pools.cursorSize, true], [S.pools.otherSize, true], [S.pools.sizeTotal, true]],
        changes.map((c) => h('tr', { class: 'size-change' }, h('td', null, dateTimeFull(c.at)),
          td(S.pools.approxChange(poolMoney(c.from.cursor), poolMoney(c.to.cursor)), true), td(S.pools.approxChange(poolMoney(c.from.other), poolMoney(c.to.other)), true),
          td(S.pools.approxChange(poolMoney(c.from.total), poolMoney(c.to.total)), true)))),
    ] : [];
  return section('plan', S.plan.title, null, h('div', { class: 'two' }, kvList(pairs), kvList(limits)), ...autoModels, ...sizeHist, ...hist);
}

/* -------------------------------------------------------------------- more */
export function moreSection(v) {
  const e = v.extras;
  const blocks = [];
  if (e.legacy_usage) {
    const l = e.legacy_usage.value;
    for (const [name, m] of Object.entries(l.models || {})) {
      blocks.push(h('div', null, h('h3', null, S.punct.pair(S.more.legacy, name)), kvList([
        [S.more.startOfMonth, l.startOfMonth ? dateFull(l.startOfMonth) : '—'], [S.more.requests, m.numRequests ?? '—'], [S.more.requestsTotal, m.numRequestsTotal ?? '—'],
        [S.more.tokensUsed, m.numTokens ?? '—'], [S.more.maxRequests, m.maxRequestUsage ?? S.plan.unlimited], [S.more.maxTokens, m.maxTokenUsage ?? S.plan.unlimited]]),
      h('p', { class: 'caption gap-top' }, S.more.legacyNote)));
    }
  }
  if (e.team_spend) {
    const t = e.team_spend.value;
    blocks.push(h('div', null, h('h3', null, S.more.teamSpend), kvList([
      [S.more.members, t.totalMembers ?? '—'], [S.more.maxUser, money(t.maxUserSpendCents)], [S.more.limitedUsers, t.limitedUserCount ?? '—'],
      t.own ? [S.more.ownSpend, money(t.own.spendCents)] : null, t.own ? [S.more.ownIncluded, money(t.own.includedSpendCents)] : null, t.own ? [S.more.ownPct, percent(t.own.pctTotal)] : null])));
  }
  if (e.pricing) {
    blocks.push(h('div', null, h('h3', null, S.more.flags), kvList(Object.entries(e.pricing.value).map(([k, val]) => [k, yn(val)]))));
  }
  const dm = v.daily;
  const modelsByDay = new Map();
  for (const m of dm.models) {
    if (!modelsByDay.has(m.date_ms)) modelsByDay.set(m.date_ms, []);
    modelsByDay.get(m.date_ms).push(`${m.model} ×${m.count}`);
  }
  return section('more', S.more.title, null,
    blocks.length ? h('div', { class: 'two' }, blocks) : null,
    h('h3', null, S.more.analytics),
    dm.days.length
      ? table([[S.more.day], [S.more.agentRequests, true], [S.more.included, true], [S.more.usageBased, true], [S.more.linesAdded, true], [S.more.linesDeleted, true], [S.more.accepted, true], [S.more.accepts, true], [S.more.applies, true], [S.more.models]],
        [...dm.days].reverse().map((d) => h('tr', null, h('td', null, new Date(d.date_ms).toISOString().slice(0, 10)), td(integer(d.agent_requests), true), td(integer(d.subscription_included_reqs), true), td(integer(d.usage_based_reqs), true),
          td(integer(d.lines_added), true), td(integer(d.lines_deleted), true), td(`${integer(d.accepted_lines_added)} / ${integer(d.accepted_lines_deleted)}`, true), td(integer(d.total_accepts), true), td(integer(d.total_applies), true),
          h('td', { class: 'wrap' }, (modelsByDay.get(d.date_ms) || []).join(S.punct.list)))))
      : h('p', { class: 'muted' }, S.more.none));
}

/* ------------------------------------------------------------- diagnostics */
export function diagnosticsSection(v, ui, actions) {
  const byId = new Map(v.fetchLog.map((f) => [f.endpoint, f]));
  const known = [...ENDPOINT_IDS, ...v.fetchLog.map((f) => f.endpoint).filter((id) => !ENDPOINT_IDS.includes(id))];
  const rawBox = h('div', { id: 'raw-box' });
  const rows = known.map((id) => {
    const f = byId.get(id);
    const name = S.diag.endpoints[id] || id;
    const status = !f ? h('span', { class: 'pill' }, S.diag.never) : f.ok ? h('span', { class: 'pill good' }, S.diag.ok)
      : h('span', { class: `pill ${f.error_class === 'skipped' ? '' : 'bad'}` }, S.diag.errorClass[f.error_class] || f.error_class || '?');
    return h('tr', null,
      h('td', null, name, h('span', { class: 'muted' }, ` (${id})`)),
      h('td', null, f ? dateTimeFull(f.at) : '—'),
      td(f && f.http_status != null ? f.http_status : '—', true),
      td(f && f.duration_ms != null ? S.diag.ms(f.duration_ms) : '—', true),
      h('td', null, status, f && f.error_text && !f.ok ? h('span', { class: 'muted' }, ` ${f.error_text}`) : null),
      td(f ? f.rows_stored : '—', true),
      h('td', null, h('button', { class: 'btn', type: 'button', 'data-raw': id, onClick: () => actions.showRaw(id, rawBox) }, S.diag.showRaw)));
  });
  return section('diagnostics', S.diag.title, S.diag.intro,
    h('div', { class: 'row' },
      h('span', { id: 'diag-auto' }, S.punct.pair(S.auto.diag, actions.autoText())),
      h('button', { class: 'btn primary', type: 'button', id: 'diag-fetch', onClick: actions.fetchNow }, S.diag.fetchNow),
      h('span', { class: 'toast', id: 'diag-state' }, actions.statusText()),
      h('span', { class: 'toast', id: 'dnr-state' }, ui.dnrText || '')),
    table([[S.diag.endpoint], [S.diag.time], [S.diag.status, true], [S.diag.duration, true], [S.diag.error], [S.diag.rows, true], ['']], rows, null, { auto: true }),
    h('p', { class: 'caption' }, S.diag.attemptNote),
    v.extraCheck ? h('p', { class: 'caption', id: 'extra-check' }, S.diag.extraCheck(money(v.extraCheck.api), money(v.extraCheck.events), money(v.extraCheck.diff))) : null,
    rawBox);
}

/* ---------------------------------------------------------------- database */
export function databaseSection(v, info, actions) {
  const warn = info.size > DB_SIZE_WARN_BYTES ? h('div', { class: 'banner', role: 'status' }, h('strong', null, S.db.sizeWarn(bytes(info.size)))) : null;
  return section('database', S.db.title, S.db.storageNote,
    warn,
    kvList([[S.db.size, bytes(info.size)], ...Object.entries(v.counts).map(([t, n]) => [S.db.tables[t] || t, integer(n)])]),
    h('div', { class: 'row gap-top' }, h('button', { class: 'btn', type: 'button', id: 'db-export', onClick: actions.exportDb }, S.db.export)));
}

