// Unit assumptions for every money-like field, in ONE place.
//
// Everything is converted to US cents by toCents() before it reaches the
// database. The map of the API does not carry units, so each field group has
// one constant; correcting a wrong assumption is a one-line change here (see
// docs/api-notes.md for what each group covers and why).

export const UNIT = Object.freeze({ CENTS: 1, DOLLARS: 100 }); // cents per unit

export const FIELD_UNITS = Object.freeze({
  // usage-summary: individualUsage/teamUsage plan.* and onDemand.*
  usageSummary: UNIT.CENTS,
  // get-current-period-usage: planUsage.*, spendLimitUsage.*
  currentPeriod: UNIT.CENTS,
  // usage events: chargedCents, cursorTokenFee, tokenUsage.totalCents
  events: UNIT.CENTS,
  // get-aggregated-usage-events: totalCents, totalCostCents
  aggregates: UNIT.CENTS,
  // get-team-spend: spendCents, includedSpendCents, maxUserSpendCents
  teamSpend: UNIT.CENTS,
  // get-hard-limit: hardLimit (the monthly spend cap). Assumed whole dollars.
  hardLimit: UNIT.DOLLARS,
  // auth/stripe: customerBalance
  balance: UNIT.CENTS,
});

// The one conversion function: API number (or numeric text) -> cents, or null.
export function toCents(value, group) {
  const unit = FIELD_UNITS[group];
  if (unit === undefined) throw new Error(`unknown unit group: ${group}`);
  const n = toNumber(value);
  return n === null ? null : n * unit;
}

export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
