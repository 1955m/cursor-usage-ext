import { describe, expect, it } from 'vitest';
import { teamPool, teamPoolView } from '../../src/shared/team.js';

// Synthetic numbers only: money in cents, a hard limit of 100000 cents ($1,000).
const snap = (usedCents, limitCents) => ({ pooled_used_cents: usedCents, hard_limit_cents: limitCents });

describe('team pool numbers', () => {
  it('percent of the hard limit, and the money left', () => {
    expect(teamPool(snap(40000, 100000))).toEqual({ usedCents: 40000, limitCents: 100000, pct: 40, leftCents: 60000, level: 'ok' });
  });

  it('the warning levels start above 90 and above 97 percent, not at them', () => {
    expect(teamPool(snap(90000, 100000)).level).toBe('ok');
    expect(teamPool(snap(90100, 100000)).level).toBe('warn');
    expect(teamPool(snap(97000, 100000)).level).toBe('warn');
    expect(teamPool(snap(97100, 100000)).level).toBe('critical');
  });

  it('over the limit: the money left is negative and the level is critical', () => {
    const p = teamPool(snap(101000, 100000));
    expect(p.leftCents).toBe(-1000);
    expect(p.level).toBe('critical');
  });

  it('a missing reading stays missing, never 0', () => {
    for (const s of [snap(null, 100000), snap(40000, null), snap(40000, 0), null, undefined]) {
      expect(teamPool(s)).toMatchObject({ pct: null, leftCents: null, level: 'none' });
    }
  });
});

describe('team pool text', () => {
  it('nearly full: two decimals, so 99.951 is not shown as 100, the money left, and the warning note', () => {
    const v = teamPoolView(snap(99951, 100000));
    expect(v.pctText).toBe('99.95%');
    expect(v.ofText).toBe('$999.51 / $1,000');
    expect(v.leftText).toBe('$0.49 left');
    expect(v.note).toBe('Almost used up');
    expect(v.barPct).toBeCloseTo(99.951, 3);
  });

  it('between 90 and 97 percent: the quick warning note', () => {
    const v = teamPoolView(snap(93000, 100000));
    expect(v.pctText).toBe('93%');
    expect(v.note).toBe('Nearly used up');
  });

  it('under 90 percent: no note, the money left in full', () => {
    const v = teamPoolView(snap(40000, 100000));
    expect(v).toMatchObject({ pctText: '40%', ofText: '$400.00 / $1,000', leftText: '$600.00 left', note: null, barPct: 40, level: 'ok' });
  });

  it('a real zero is 0%, not a missing reading', () => {
    const v = teamPoolView(snap(0, 100000));
    expect(v).toMatchObject({ pctText: '0%', level: 'ok', barPct: 0 });
  });

  it('over the limit: the overage, the bar held at full, and the over-limit note', () => {
    const v = teamPoolView(snap(101000, 100000));
    expect(v).toMatchObject({ pctText: '101%', leftText: '$10.00 over', note: 'Over the limit', barPct: 100 });
  });

  it('a missing reading shows an em dash, never 0', () => {
    const noUsed = teamPoolView(snap(null, 100000));
    expect(noUsed).toMatchObject({ pctText: '—', ofText: '— / $1,000', leftText: '—', note: null, barPct: null });
    const noLimit = teamPoolView(snap(40000, null));
    expect(noLimit).toMatchObject({ pctText: '—', ofText: '$400.00 / —', leftText: '—', barPct: null });
    expect(teamPoolView(null).pctText).toBe('—');
  });
});
