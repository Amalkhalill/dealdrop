'use strict';

// Pure unit tests (no database, no mock): the payment rules. Run anywhere: node --test tests/paymentRules.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/domain/paymentRules');

test('charge key joins reservation id and client key, and splits back', () => {
  const key = rules.chargeKeyFor(42, 'abc:def-1');
  assert.equal(key, '42:abc:def-1');
  assert.deepEqual(rules.splitChargeKey(key), { reservationId: 42, clientKey: 'abc:def-1' });
});

test('card helpers: spaces and dashes are ignored, only last 4 digits are exposed', () => {
  assert.equal(rules.normalizeCard('4242 4242-4242 4242'), '4242424242424242');
  assert.equal(rules.last4Of('4000 0000 0000 0119'), '0119');
  assert.equal(rules.isPlausibleCard('4242 4242 4242 4242'), true);
  assert.equal(rules.isPlausibleCard('123'), false);
  assert.equal(rules.isPlausibleCard('4242 4242 4242 424a'), false);
});

test('backoff: 5, 10, 20, 40 seconds, then never more than 60', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map(rules.backoffSeconds), [5, 10, 20, 40, 60, 60, 60]);
  assert.equal(rules.backoffSeconds(0), 5);
});

test('max wait and grace period boundaries', () => {
  assert.equal(rules.isPastMaxWait(1799, 30), false);
  assert.equal(rules.isPastMaxWait(1800, 30), true);
  assert.equal(rules.isPastGrace(59, 60), false);
  assert.equal(rules.isPastGrace(60, 60), true);
});

test('provider status -> decision: only a definitive answer is a result, pending/unknown is NOT', () => {
  assert.deepEqual(rules.outcomeFromCharge({ status: 'approved', amount: '60.00' }), { kind: 'approved', amount: '60.00' });
  assert.deepEqual(rules.outcomeFromCharge({ status: 'declined', failure_reason: 'insufficient_funds' }), { kind: 'declined', reason: 'insufficient_funds' });
  assert.deepEqual(rules.outcomeFromCharge({ status: 'rejected', failure_reason: 'invalid_card' }), { kind: 'declined', reason: 'invalid_card' });
  assert.deepEqual(rules.outcomeFromCharge({ status: 'cancelled' }), { kind: 'cancelled', reason: 'cancelled' });
  assert.equal(rules.outcomeFromCharge({ status: 'pending' }), null);
  assert.equal(rules.outcomeFromCharge({ status: 'refunded' }), null);
  assert.equal(rules.outcomeFromCharge(null), null);
});

const payment = (status, extra = {}) => ({ id: 1, status, amount: '60', card_last4: '4242', failure_reason: null, ...extra });

test('HTTP answers: approved 200, pending 202 (never a decline), declined 402', () => {
  assert.equal(rules.buildPayResponse(payment('APPROVED'), { status: 'CONFIRMED' }).status, 200);
  const pending = rules.buildPayResponse(payment('PENDING'), { status: 'PAYMENT_PENDING' });
  assert.equal(pending.status, 202);
  assert.equal(pending.body.payment.status, 'PENDING');
  assert.equal(pending.body.reservation.status, 'PAYMENT_PENDING');
  const declined = rules.buildPayResponse(payment('DECLINED', { failure_reason: 'insufficient_funds' }), { status: 'ACTIVE_HOLD' });
  assert.equal(declined.status, 402);
  assert.equal(declined.body.error.code, 'PAYMENT_DECLINED');
  assert.match(declined.body.error.message, /still active/);
  const expired = rules.buildPayResponse(payment('DECLINED'), { status: 'EXPIRED' });
  assert.match(expired.body.error.message, /expired/);
  assert.equal(rules.buildPayResponse(payment('ABANDONED'), { status: 'EXPIRED' }).body.error.code, 'PAYMENT_FAILED');
  assert.equal(rules.buildPayResponse(payment('APPROVED'), {}).body.payment.amount, '60.00');
});
