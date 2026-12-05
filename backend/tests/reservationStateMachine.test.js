'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const AppError = require('../src/errors/AppError');
const { RESERVATION_STATUS } = require('../src/domain/constants');
const { canTransitionReservation, assertReservationTransition } = require('../src/domain/reservationStateMachine');

const ALL = Object.values(RESERVATION_STATUS);
const ALLOWED = [
  ['ACTIVE_HOLD', 'PAYMENT_PENDING'],
  ['ACTIVE_HOLD', 'CANCELLED'],
  ['ACTIVE_HOLD', 'EXPIRED'],
  ['PAYMENT_PENDING', 'CONFIRMED'],
  ['PAYMENT_PENDING', 'ACTIVE_HOLD'],
  ['PAYMENT_PENDING', 'EXPIRED'],
];

test('exactly the 6 designed reservation transitions are allowed; the other 19 pairs are rejected', () => {
  let allowed = 0;
  for (const from of ALL) {
    for (const to of ALL) {
      const expected = ALLOWED.some(([a, b]) => a === from && b === to);
      assert.equal(canTransitionReservation(from, to), expected, `${from} -> ${to}`);
      if (expected) allowed += 1;
    }
  }
  assert.equal(allowed, 6);
  assert.equal(ALL.length * ALL.length - allowed, 19);
});

test('CONFIRMED, CANCELLED and EXPIRED are final', () => {
  for (const final of ['CONFIRMED', 'CANCELLED', 'EXPIRED']) {
    for (const to of ALL) assert.equal(canTransitionReservation(final, to), false, `${final} -> ${to}`);
  }
});

test('only an ACTIVE_HOLD can be cancelled; a PAYMENT_PENDING reservation cannot be cancelled', () => {
  assert.equal(canTransitionReservation('ACTIVE_HOLD', 'CANCELLED'), true);
  assert.equal(canTransitionReservation('PAYMENT_PENDING', 'CANCELLED'), false);
});

test('assertReservationTransition throws 409 INVALID_STATE for an illegal move', () => {
  assert.doesNotThrow(() => assertReservationTransition('ACTIVE_HOLD', 'EXPIRED'));
  assert.throws(
    () => assertReservationTransition('CONFIRMED', 'CANCELLED'),
    (err) => err instanceof AppError && err.status === 409 && err.code === 'INVALID_STATE',
  );
});