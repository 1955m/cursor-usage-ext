// What the popup and the dashboard print about the two included pools, as text. One function, so both screens
// show the same numbers (like team.js for the team pool). A missing number stays missing: an em dash and an
// empty bar, never 0. Money that comes from a derived pool size is always worded as an estimate.
import { S } from '../i18n.js';
import { kindBucket } from './aggregate.js';
import { ago, dateKeyLabel, dateTime, dateTimeFull, money, moneyAxis, percent } from './format.js';
import {
  POOLS, basisChanges, blendedSizeCents, clampPct, extraSince, fullSince, latestUse, planFactsOf, poolReading, projectPool,
} from './pools.js';

const FIELD = { cursor: 'pct_auto', other: 'pct_api' };

// Whole dollars from $10 up, cents below that.
export const poolMoney = (cents) => money(cents, { digits: Math.abs(cents) >= 1000 ? 0 : 2 });

export function latestText(latest, now) {
  if (!latest) return S.pools.latestNone;
  const pool = latest.extra ? `${latest.poolLabel}${S.pools.joiner}${S.pools.latestExtra}` : latest.poolLabel;
  return S.pools.latestLine(latest.model, pool, ago(latest.ts, now));
}

/**
 * @param {object} o
 * @param {object} o.snap         the newest reading of the cycle
 * @param {object[]} o.rows       the cycle's readings in time order (taken_at, pct_auto, pct_api, pool_cursor_cents, pool_other_cents)
 * @param {object[]} o.events     the cycle's events (the ones billed as extra are enough): { ts, model, kind, charged_cents }
 * @param {object|null} o.latestEvent  the newest event
 * @param {{name: string|null, autoBucketModels: string[]}} o.plan
 * @param {number} o.now
 * @param {boolean} [o.current]   the newest cycle (the projection only makes sense there)
 */
export function poolsView({ snap, rows = [], events = [], latestEvent = null, plan = { name: null, autoBucketModels: [] }, now, current = true }) {
  const auto = plan.autoBucketModels || [];
  const cycleStart = snap.cycle_start ?? 0;
  const extraEvents = events.filter((e) => kindBucket(e.kind) === 'extra');
  const eventsExtra = extraEvents.reduce((s, e) => s + (e.charged_cents || 0), 0);
  const apiExtra = snap.ondemand_used_cents ?? null;
  // The split of the extra spend comes from the events; scaled to the API's own total so the parts add up to it
  // (the two differ by a few cents: Cursor splits the one event that fills a pool).
  const scale = apiExtra != null && apiExtra > 0 && eventsExtra > 0 ? apiExtra / eventsExtra : 1;

  const cards = POOLS.map((which) => {
    const r = poolReading(snap, which);
    const run = r.full ? fullSince(rows, FIELD[which]) : null;
    const sinceTs = run && run.observed ? run.since : cycleStart;
    const cycleExtra = extraSince(extraEvents, which, cycleStart, auto) * scale;
    const afterFull = r.full ? extraSince(extraEvents, which, sinceTs, auto) * scale : null;
    const L = S.pools[which];
    let extraText = null;
    if (r.full && afterFull != null) extraText = S.pools.extraAfterFull(money(afterFull));
    else if (!r.full && r.state === 'open' && cycleExtra > 0) extraText = S.pools.extraEarlier(money(cycleExtra));
    return {
      which,
      id: `pool-${which}`,
      label: L.label,
      short: L.short,
      hint: L.hint,
      members: L.members,
      state: r.state,
      full: r.full,
      pct: r.pct,
      pctText: r.pctShown == null ? '—' : percent(r.pctShown, 1),
      barPct: r.pctShown,
      ofText: r.usedCents != null && r.sizeCents != null ? S.pools.of(poolMoney(r.usedCents), moneyAxis(r.sizeCents)) : null,
      sizeUnknownText: r.usedCents == null || r.sizeCents == null ? S.pools.sizeUnknown : null,
      stateText: r.state === 'full' ? S.pools.full : r.state === 'open' ? S.pools.open : S.pools.unknown,
      sinceText: run ? (run.observed ? S.pools.fullSince(dateTime(run.since)) : S.pools.fullAtLeast(dateTime(run.since))) : null,
      extraText,
      extraCents: cycleExtra,
      sizeCents: r.sizeCents,
      usedCents: r.usedCents,
    };
  });

  const extra = {
    cents: apiExtra,
    valueText: money(apiExtra),
    hint: apiExtra != null && apiExtra <= 0 ? S.pools.extraNone : S.pools.extraHint,
    parts: cards.filter((c) => c.extraCents > 0 && apiExtra > 0).map((c) => ({ which: c.which, text: S.pools.extraPool(c.label, money(c.extraCents)) })),
  };

  const use = latestEvent ? latestUse([latestEvent], auto) : null;
  const latest = use ? { ...use, poolLabel: S.pools[use.pool].label, whenFull: dateTimeFull(use.ts) } : null;

  const covered = snap.total_spend_cents ?? snap.plan_total_cents ?? snap.plan_used_cents ?? null;
  const size = blendedSizeCents(snap);
  const blended = {
    label: S.pools.blended,
    hint: S.pools.blendedHint,
    pct: snap.pct_total ?? null,
    pctText: percent(snap.pct_total ?? null, 1),
    barPct: clampPct(snap.pct_total ?? null),
    coveredCents: covered,
    sizeCents: size,
    ofText: covered == null ? null : size != null ? S.pools.blendedOf(money(covered), poolMoney(size)) : money(covered),
    bonusText: snap.bonus_spend_cents > 0 ? `${S.pools.bonus} ${money(snap.bonus_spend_cents)}` : null,
    planName: plan.name ? S.pools.plan(plan.name) : null,
    planText: [plan.name ? S.pools.plan(plan.name) : null, size != null ? S.pools.planSize(poolMoney(size)) : null].filter(Boolean).join(' ') || null,
  };

  const changes = basisChanges(rows);
  const lastChange = changes.length ? changes[changes.length - 1] : null;
  const changeNote = lastChange ? S.pools.changed(dateTime(lastChange.at), poolMoney(lastChange.from.total), poolMoney(lastChange.to.total)) : null;

  const projection = POOLS.map((which) => {
    const r = poolReading(snap, which);
    const pr = current && !r.full ? projectPool({ pct: r.pct, cycleStart: snap.cycle_start, cycleEnd: snap.cycle_end, now }) : null;
    return {
      which,
      short: S.pools[which].short,
      full: r.full,
      pct: pr ? pr.pct : null,
      text: r.full ? S.pools.projectFullNow : pr ? S.pools.projectEnd(percent(Math.min(pr.pct, 999), 0)) : '—',
      fullText: pr ? (pr.fullAt != null ? S.pools.projectFull(dateKeyLabel(pr.fullAt)) : S.pools.projectOk) : null,
    };
  });

  return { cards, extra, latest, blended, plan, changes, changeNote, projection, autoBucketModels: auto };
}

// The same view from a dashboard view model (view.js deriveView()).
export function poolsFromDashboard(v) {
  const events = v.events || [];
  return poolsView({
    snap: v.snap,
    rows: v.snapshots || [],
    events,
    latestEvent: events.length ? events[events.length - 1] : null, // eventsBetween() is ordered by time
    plan: planFactsOf(v.planHistory && v.planHistory[0]),
    now: v.now,
    current: v.isCurrent,
  });
}

// The same view from popupData().
export function poolsFromPopup(d, now) {
  return poolsView({ snap: d.snapshot, rows: d.pools.rows, events: d.pools.events, latestEvent: d.pools.latestEvent, plan: d.pools.plan, now, current: true });
}
