import { describe, expect, it } from 'vitest';
import { FIELD_UNITS, UNIT, toCents, toNumber } from '../../src/collector/units.js';

describe('units', () => {
  it('converts per field group with one function', () => {
    expect(toCents(1234, 'usageSummary')).toBe(1234);
    expect(toCents('500000', 'currentPeriod')).toBe(500000);
    expect(toCents(100, 'hardLimit')).toBe(100 * UNIT.DOLLARS);
    expect(toCents(null, 'events')).toBeNull();
    expect(toCents('abc', 'events')).toBeNull();
    expect(toCents(undefined, 'aggregates')).toBeNull();
  });

  it('rejects an unknown group so a typo cannot pass silently', () => {
    expect(() => toCents(1, 'nope')).toThrow(/unknown unit group/);
  });

  it('has a unit for every group the normalizers use', () => {
    for (const g of ['usageSummary', 'currentPeriod', 'events', 'aggregates', 'teamSpend', 'hardLimit', 'balance']) {
      expect(FIELD_UNITS[g]).toBeGreaterThan(0);
    }
  });

  it('toNumber accepts numeric text only', () => {
    expect(toNumber('12')).toBe(12);
    expect(toNumber('')).toBeNull();
    expect(toNumber(NaN)).toBeNull();
  });
});
