'use strict';

// The reconciliation rules (design section 5), as a pure function over one row of numbers.
// The SQL in ledgerService collects the numbers; this decides whether they agree.
//
//  1. counters match the ledger:  available = starting + SUM(delta_available)
//                                 held      = SUM(delta_held)
//                                 sold      = SUM(delta_sold)
//  2. counters match the reservations:  held = quantity of ACTIVE_HOLD + PAYMENT_PENDING + OFFERED
//                                       sold = quantity of CONFIRMED
//  3. available + held + sold = total, and no counter is negative
function reconcileDeal(row) {
  const num = (value) => Number(value);
  const counters = {
    starting: num(row.starting_stock),
    total: num(row.total_stock),
    available: num(row.available_stock),
    held: num(row.held_stock),
    sold: num(row.sold_stock),
  };
  const ledger = {
    available: num(row.ledger_available), // already includes the starting stock
    held: num(row.ledger_held),
    sold: num(row.ledger_sold),
  };
  const reservations = { held: num(row.reservations_held), sold: num(row.reservations_sold) };

  const differences = [];
  const compare = (check, expected, actual) => {
    if (expected !== actual) differences.push({ check, expected, actual });
  };
  compare('available_vs_ledger', ledger.available, counters.available);
  compare('held_vs_ledger', ledger.held, counters.held);
  compare('sold_vs_ledger', ledger.sold, counters.sold);
  compare('held_vs_reservations', reservations.held, counters.held);
  compare('sold_vs_reservations', reservations.sold, counters.sold);

  const invariantOk = counters.available + counters.held + counters.sold === counters.total;
  if (!invariantOk) {
    differences.push({ check: 'available_plus_held_plus_sold_equals_total', expected: counters.total, actual: counters.available + counters.held + counters.sold });
  }
  const nonNegativeOk = counters.available >= 0 && counters.held >= 0 && counters.sold >= 0;
  if (!nonNegativeOk) {
    differences.push({ check: 'no_negative_counter', expected: '>= 0', actual: `${counters.available}/${counters.held}/${counters.sold}` });
  }

  return {
    deal_id: row.id,
    title: row.title,
    status: row.status,
    balanced: differences.length === 0,
    counters,
    ledger,
    reservations,
    invariant_ok: invariantOk,
    non_negative_ok: nonNegativeOk,
    differences,
  };
}

module.exports = { reconcileDeal };
