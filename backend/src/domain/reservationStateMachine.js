'use strict';

// Reservation lifecycle (design section 4). No database, only rules.
//
//   ACTIVE_HOLD --pay starts (hold still valid)--> PAYMENT_PENDING --approved--> CONFIRMED (final)
//   ACTIVE_HOLD --customer cancels--> CANCELLED (final)
//   ACTIVE_HOLD --worker, time is up--> EXPIRED (final)
//   PAYMENT_PENDING --declined, hold NOT yet expired--> ACTIVE_HOLD
//   PAYMENT_PENDING --declined after expiry / payment gave up--> EXPIRED
//   OFFERED --customer accepts the waitlist offer in time--> ACTIVE_HOLD (a normal hold starts)
//   OFFERED --customer declines--> CANCELLED
//   OFFERED --the exclusive window runs out--> EXPIRED
//
// OFFERED is only ever the STARTING status of a reservation created for a waiting customer
// (like ACTIVE_HOLD is for a normal reserve); nothing moves INTO it.
//
// Only an ACTIVE_HOLD can be cancelled. A PAYMENT_PENDING reservation is never expired by the
// expiry sweep: its units stay held until the payment outcome is known.

const AppError = require('../errors/AppError');
const { RESERVATION_STATUS: R } = require('./constants');

const TRANSITIONS = Object.freeze({
  [R.ACTIVE_HOLD]: [R.PAYMENT_PENDING, R.CANCELLED, R.EXPIRED],
  [R.PAYMENT_PENDING]: [R.CONFIRMED, R.ACTIVE_HOLD, R.EXPIRED],
  [R.OFFERED]: [R.ACTIVE_HOLD, R.CANCELLED, R.EXPIRED],
  [R.CONFIRMED]: [],
  [R.CANCELLED]: [],
  [R.EXPIRED]: [],
});

function canTransitionReservation(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function assertReservationTransition(from, to) {
  if (!canTransitionReservation(from, to)) {
    throw new AppError(409, 'INVALID_STATE', `A reservation cannot move from ${from} to ${to}`);
  }
}

module.exports = { TRANSITIONS, canTransitionReservation, assertReservationTransition };
