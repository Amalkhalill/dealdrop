'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reconcileDeal } = require('../src/domain/reconciliation');

// A healthy deal: 10 units, 4 held (2 reservations), 3 sold, 3 available.
// Ledger: starting 10; reserved 7 (-7 available, +7 held); confirmed 3 (-3 held, +3 sold).
const healthy = () => ({
  id: 1, title: 'Deal', status: 'LIVE',
  starting_stock: 10, total_stock: 10, available_stock: 3, held_stock: 4, sold_stock: 3,
  ledger_available: '3', ledger_held: '4', ledger_sold: '3', // SQL SUM() comes back as a string
  reservations_held: '4', reservations_sold: '3',
});

const checksOf = (report) => report.differences.map((d) => d.check).sort();

test('a healthy deal balances (numbers may arrive as strings from SQL SUM)', () => {
  const report = reconcileDeal(healthy());
  assert.equal(report.balanced, true);
  assert.deepEqual(report.differences, []);
  assert.equal(report.invariant_ok, true);
  assert.equal(report.non_negative_ok, true);
  assert.deepEqual(report.counters, { starting: 10, total: 10, available: 3, held: 4, sold: 3 });
});

test('a deal with no history at all (draft, scheduled) balances: ledger available = starting stock', () => {
  const report = reconcileDeal({
    id: 2, title: 'New', status: 'SCHEDULED',
    starting_stock: 50, total_stock: 50, available_stock: 50, held_stock: 0, sold_stock: 0,
    ledger_available: 50, ledger_held: 0, ledger_sold: 0, reservations_held: 0, reservations_sold: 0,
  });
  assert.equal(report.balanced, true);
});

test('stock moved without a ledger entry is detected (counters vs ledger)', () => {
  const row = { ...healthy(), available_stock: 2, held_stock: 5 }; // one unit "moved" with no ledger row
  const report = reconcileDeal(row);
  assert.equal(report.balanced, false);
  assert.deepEqual(checksOf(report), ['available_vs_ledger', 'held_vs_ledger', 'held_vs_reservations'].sort());
});

test('held units that no reservation accounts for are detected (counters vs reservations)', () => {
  const report = reconcileDeal({ ...healthy(), reservations_held: 3 });
  assert.equal(report.balanced, false);
  assert.deepEqual(checksOf(report), ['held_vs_reservations']);
  assert.deepEqual(report.differences[0], { check: 'held_vs_reservations', expected: 3, actual: 4 });
});

test('sold units that do not match CONFIRMED reservations are detected', () => {
  const report = reconcileDeal({ ...healthy(), reservations_sold: 2 });
  assert.deepEqual(checksOf(report), ['sold_vs_reservations']);
});

test('a broken invariant (available + held + sold != total) is detected', () => {
  const report = reconcileDeal({ ...healthy(), total_stock: 11 });
  assert.equal(report.invariant_ok, false);
  assert.ok(checksOf(report).includes('available_plus_held_plus_sold_equals_total'));
  assert.equal(report.balanced, false);
});

test('a negative counter is detected', () => {
  const report = reconcileDeal({
    id: 3, title: 'Broken', status: 'LIVE',
    starting_stock: 10, total_stock: 10, available_stock: -1, held_stock: 8, sold_stock: 3,
    ledger_available: -1, ledger_held: 8, ledger_sold: 3, reservations_held: 8, reservations_sold: 3,
  });
  assert.equal(report.non_negative_ok, false);
  assert.equal(report.balanced, false);
});

test('a fully sold-out deal balances', () => {
  const report = reconcileDeal({
    id: 4, title: 'Sneakers', status: 'SOLD_OUT',
    starting_stock: 10, total_stock: 10, available_stock: 0, held_stock: 0, sold_stock: 10,
    ledger_available: 0, ledger_held: 0, ledger_sold: 10, reservations_held: 0, reservations_sold: 10,
  });
  assert.equal(report.balanced, true);
});