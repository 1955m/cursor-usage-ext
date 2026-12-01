// The team pool: the team's pooled spend against the team hard limit. One pure function, so the popup
// and the dashboard print the same numbers. A missing reading stays missing (an em dash), never 0.
import { S } from '../i18n.js';
import { money, moneyAxis, percent } from './format.js';

export const POOL_WARN_PCT = 90;
export const POOL_CRITICAL_PCT = 97;

// snap: a snapshots row, or null. Money in cents; pct in percent (40 means 40 %).
export function teamPool(snap) {
  const usedCents = snap?.pooled_used_cents ?? null;
  const limitCents = snap?.hard_limit_cents ?? null;
  const known = usedCents != null && limitCents != null && limitCents > 0;
  const pct = known ? (usedCents / limitCents) * 100 : null;
  const leftCents = known ? limitCents - usedCents : null;
  const level = pct == null ? 'none' : pct > POOL_CRITICAL_PCT ? 'critical' : pct > POOL_WARN_PCT ? 'warn' : 'ok';
  return { usedCents, limitCents, pct, leftCents, level };
}

// Everything the popup and the dashboard print about the pool, as text.
export function teamPoolView(snap) {
  const p = teamPool(snap);
  const over = p.leftCents != null && p.leftCents < 0;
  let note = null;
  if (p.pct > 100) note = S.team.over;
  else if (p.pct > POOL_CRITICAL_PCT) note = S.team.critical;
  else if (p.pct > POOL_WARN_PCT) note = S.team.warn;
  return {
    ...p,
    pctText: percent(p.pct, 2),
    barPct: p.pct == null ? null : Math.min(100, Math.max(0, p.pct)),
    ofText: S.team.of(money(p.usedCents), moneyAxis(p.limitCents)),
    leftText: p.leftCents == null ? '—' : over ? S.team.overBy(money(-p.leftCents)) : S.team.left(money(p.leftCents)),
    note,
  };
}
