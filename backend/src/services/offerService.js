'use strict';

// Responding to a waitlist offer: accept or decline.
// An offer is a reservation in status OFFERED (see waitlistHandoff.js). The customer has a short
// exclusive window (WAITLIST_OFFER_MINUTES, 5 by default) to take it.

const AppError = require('../errors/AppError');
const logger = require('../config/logger');
const { sequelize } = require('../models');
const { assertCan } = require('../policies');
const { RESERVATION_STATUS: R, LEDGER_TYPE, ACTOR_TYPE, WAITLIST_STATUS } = require('../domain/constants');
const { assertReservationTransition } = require('../domain/reservationStateMachine');
const { hashRequest } = require('../domain/idempotency');
const { withRetry } = require('../db/retry');
const stock = require('../../sql/stock.sql');
const waitlist = require('../../sql/waitlist.sql');
const idempotency = require('./idempotencyService');
const { releaseHold, toReservationView } = require('./reservationService');

const ACCEPT_ENDPOINT = 'POST /reservations/:id/accept-offer';
const DECLINE_ENDPOINT = 'POST /reservations/:id/decline-offer';

// ---------------------------------------------------------------- accept
// ONE transaction. Lock order: idempotency row -> reservation row -> waitlist entry.
// The reservation row lock is the same one expiry, cancel and decline take, so exactly one of
// them wins. The "is it still in time?" question is answered by the database clock
// (clock_timestamp()) AFTER the lock is held, inside the UPDATE itself.
async function acceptOffer(user, reservationId, idempotencyKey) {
  const requestHash = hashRequest({ endpoint: ACCEPT_ENDPOINT, targetId: reservationId, payload: {} });

  return withRetry(() => sequelize.transaction(async (transaction) => {
    const idem = await idempotency.begin(transaction, {
      userId: user.id, endpoint: ACCEPT_ENDPOINT, key: idempotencyKey, requestHash,
    });
    if (idem.replay) return { status: idem.replay.status, body: idem.replay.body, replayed: true };

    const reservation = await stock.lockReservation(transaction, reservationId);
    if (!reservation) throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
    assertCan(user, 'offers:respond', reservation); // customer -> own (404) -> must be OFFERED (409)

    // A deal that has ended sells nothing any more, also not through the waitlist. (The offer
    // simply runs out and the worker releases the unit.)
    const window = await waitlist.dealWindow(transaction, reservation.deal_id);
    if (!window || !window.not_over) {
      throw new AppError(409, 'DEAL_NOT_LIVE', 'This deal has ended, so the offer can no longer be accepted');
    }

    assertReservationTransition(R.OFFERED, R.ACTIVE_HOLD);
    const accepted = await waitlist.acceptOffer(transaction, reservationId);
    if (!accepted) throw new AppError(409, 'OFFER_EXPIRED', 'This offer has expired. The unit goes to the next customer in line');

    await waitlist.resolveByOffer(transaction, reservationId, WAITLIST_STATUS.ACCEPTED);
    await stock.insertEvent(transaction, { reservationId, from: R.OFFERED, to: R.ACTIVE_HOLD, reason: 'Waitlist offer accepted' });

    const body = { reservation: toReservationView(accepted) };
    await idempotency.complete(transaction, idem.id, 200, body);
    logger.info({ reservationId, userId: user.id }, 'waitlist offer accepted');
    return { status: 200, body, replayed: false };
  }));
}

// ---------------------------------------------------------------- decline
// Gives the unit up on purpose. It is released like any other unit: offered to the next customer in
// line, or back to public stock when nobody is waiting. The decliner leaves the queue (rejoining = the end).
async function declineOffer(user, reservationId, idempotencyKey) {
  const requestHash = hashRequest({ endpoint: DECLINE_ENDPOINT, targetId: reservationId, payload: {} });

  return withRetry(() => sequelize.transaction(async (transaction) => {
    const idem = await idempotency.begin(transaction, {
      userId: user.id, endpoint: DECLINE_ENDPOINT, key: idempotencyKey, requestHash,
    });
    if (idem.replay) return { status: idem.replay.status, body: idem.replay.body, replayed: true };

    const reservation = await stock.lockReservation(transaction, reservationId);
    if (!reservation) throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
    assertCan(user, 'offers:respond', reservation);

    const released = await releaseHold(transaction, reservation, {
      toStatus: R.CANCELLED,
      entryType: LEDGER_TYPE.RELEASE,
      reason: 'Waitlist offer declined by customer',
      actorType: ACTOR_TYPE.USER,
      actorId: user.id,
    });

    const body = { reservation: toReservationView(released) };
    await idempotency.complete(transaction, idem.id, 200, body);
    logger.info({ reservationId, userId: user.id }, 'waitlist offer declined');
    return { status: 200, body, replayed: false };
  }));
}

module.exports = { acceptOffer, declineOffer };
