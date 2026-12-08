'use strict';

// Pure tests (no database): the analytics maths and the date-range validation.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgres://unused:unused@localhost:5432/unused';
process.env.REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rate, buildDealAnalytics, summarize } = require('../src/domain/analytics');
const { analyticsListQuery, dealAnalyticsQuery } = require('../src/validation/analyticsSchemas');

// What the SQL returns: counts arrive as STRINGS (PostgreSQL bigint), absent things as null.
const row = (over = {}) => ({
  id: 1, title: 'T', status: 'LIVE', go_live_at: '2026-12-01T10:00:00Z', ends_at: '2026-12-02T10:00:00Z',
  starting_stock: 10, total_stock: 10, available_stock: 4, held_stock: 3, sold_stock: 3,
  sold_out_at: null, sell_out_seconds: null,
  res_confirmed: '3', res_cancelled: '1', res_expired: '2', res_open: '1',
  pay_approved: '3', pay_declined: '2', pay_abandoned: '1', pay_refunded: '0', pay_pending: '4',
  wl_joined: '5', wl_accepted: '2', wl_missed: '1', wl_cancelled: '1', wl_closed: '0', wl_waiting: '1', wl_offered: '0',
  ...over,
});

test('rate: a fraction rounded to 4 decimals; null (not 0) when there is nothing to divide by', () => {
  assert.equal(rate(1, 3), 0.3333);
  assert.equal(rate(2, 3), 0.6667);
  assert.equal(rate(0, 5), 0);
  assert.equal(rate(0, 0), null);
  assert.equal(rate(3, '0'), null);
  assert.equal(rate('2', '4'), 0.5);
});

test('buildDealAnalytics: the formulas from the approved design', () => {
  const a = buildDealAnalytics(row());
  // conversion = confirmed / (confirmed + cancelled + expired) = 3 / 6; the 1 open hold is not counted yet
  assert.deepEqual(a.reservations, { confirmed: 3, cancelled: 1, expired: 2, open: 1, finished: 6, conversion_rate: 0.5, expired_rate: 0.3333 });
  // failure = (declined + abandoned) / (approved + declined + abandoned + refunded) = 3 / 6; PENDING is not counted
  assert.equal(a.payments.attempts, 6);
  assert.equal(a.payments.pending, 4);
  assert.equal(a.payments.failure_rate, 0.5);
  // waitlist conversion = accepted / (accepted + missed) = 2 / 3; cancelled, closed and waiting are not decisions
  assert.equal(a.waitlist.decided, 3);
  assert.equal(a.waitlist.conversion_rate, 0.6667);
  assert.deepEqual(a.stock, { available: 4, held: 3, sold: 3 });
  assert.deepEqual(a.time_to_sell_out, { sold_out_at: null, seconds: null });
});

test('buildDealAnalytics: no data gives null rates, never 0% or NaN', () => {
  const empty = buildDealAnalytics(row({
    res_confirmed: 0, res_cancelled: 0, res_expired: 0, res_open: 0,
    pay_approved: 0, pay_declined: 0, pay_abandoned: 0, pay_refunded: 0, pay_pending: 2,
    wl_joined: 0, wl_accepted: 0, wl_missed: 0, wl_cancelled: 0, wl_closed: 0, wl_waiting: 0, wl_offered: 0,
  }));
  assert.equal(empty.reservations.conversion_rate, null);
  assert.equal(empty.reservations.expired_rate, null);
  assert.equal(empty.payments.failure_rate, null, 'only pending attempts: nothing has a result yet');
  assert.equal(empty.waitlist.conversion_rate, null);
});

test('buildDealAnalytics: a refunded payment is an attempt but not a failure; time to sell out is rounded', () => {
  const a = buildDealAnalytics(row({ pay_approved: 1, pay_declined: 0, pay_abandoned: 0, pay_refunded: 1, sold_out_at: '2026-12-01T10:00:07Z', sell_out_seconds: '7.4' }));
  assert.equal(a.payments.attempts, 2);
  assert.equal(a.payments.failure_rate, 0);
  assert.deepEqual(a.time_to_sell_out, { sold_out_at: '2026-12-01T10:00:07Z', seconds: 7 });
  assert.equal(buildDealAnalytics(row({ sell_out_seconds: 0, sold_out_at: 'x' })).time_to_sell_out.seconds, 0, '0 seconds is a real answer, not "no data"');
});

test('summarize: rates come from the summed counts, not from an average of rates', () => {
  // deal 1: 1 payment attempt, failed (100%).  deal 2: 99 attempts, none failed (0%).
  const d1 = buildDealAnalytics(row({ id: 1, pay_approved: 0, pay_declined: 1, pay_abandoned: 0, pay_refunded: 0 }));
  const d2 = buildDealAnalytics(row({ id: 2, pay_approved: 99, pay_declined: 0, pay_abandoned: 0, pay_refunded: 0 }));
  const s = summarize([d1, d2]);
  assert.equal(s.payments.attempts, 100);
  assert.equal(s.payments.failure_rate, 0.01, '1 of 100, not the average of 100% and 0%');
  assert.equal(s.deals, 2);
});

test('summarize: average time to sell out only counts deals that sold out; nothing at all gives nulls', () => {
  const sold = (id, seconds) => buildDealAnalytics(row({ id, sold_out_at: '2026-12-01T10:00:00Z', sell_out_seconds: seconds }));
  const s = summarize([sold(1, 10), sold(2, 31), buildDealAnalytics(row({ id: 3 }))]);
  assert.equal(s.sold_out_deals, 2);
  assert.equal(s.average_time_to_sell_out_seconds, 21); // (10 + 31) / 2 = 20.5 -> 21
  const none = summarize([]);
  assert.equal(none.deals, 0);
  assert.equal(none.average_time_to_sell_out_seconds, null);
  assert.equal(none.payments.failure_rate, null);
  assert.equal(none.reservations.conversion_rate, null);
});

test('range validation: dates and ISO times with an offset are accepted; the range is [from, to)', () => {
  const ok = analyticsListQuery.parse({ from: '2026-12-01', to: '2026-12-08T00:00:00+05:00' });
  assert.equal(ok.from, '2026-12-01T00:00:00.000Z');
  assert.equal(ok.to, '2026-12-07T19:00:00.000Z');
  assert.equal(ok.page, 1);
  assert.equal(ok.page_size, 20);
  assert.deepEqual(dealAnalyticsQuery.parse({}), {});
  assert.equal(dealAnalyticsQuery.parse({ from: '2026-12-01T10:00:00Z' }).to, undefined, 'an open end is allowed');
});

test('range validation: nonsense, a time without an offset, and from >= to are all refused', () => {
  for (const bad of ['yesterday', '2026-13-45', '2026-12-01T10:00:00', '12/01/2026', '']) {
    assert.equal(analyticsListQuery.safeParse({ from: bad }).success, false, `"${bad}" must be refused`);
  }
  assert.equal(analyticsListQuery.safeParse({ from: '2026-12-02', to: '2026-12-01' }).success, false);
  assert.equal(dealAnalyticsQuery.safeParse({ from: '2026-12-01', to: '2026-12-01' }).success, false, 'an empty range');
  assert.equal(analyticsListQuery.safeParse({ page_size: 101 }).success, false);
  assert.equal(analyticsListQuery.safeParse({ page: 0 }).success, false);
});
