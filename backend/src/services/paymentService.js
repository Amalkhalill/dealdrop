'use strict';

const { QueryTypes } = require('sequelize');
const AppError = require('../errors/AppError');
const logger = require('../config/logger');
const env = require('../config/env');
const { sequelize } = require('../db/sequelize');
const { withRetry } = require('../db/retry');
const { hashRequest } = require('../domain/idempotency');
const { PAYMENT_STATUS: P, RESERVATION_STATUS: R } = require('../domain/constants');
const { assertReservationTransition } = require('../domain/reservationStateMachine');
const { chargeKeyFor, normalizeCard, last4Of, outcomeFromCharge, buildPayResponse } = require('../domain/paymentRules');
const { assertCan } = require('../policies');
const stock = require('../../sql/stock.sql');
const pay = require('../../sql/payment.sql');
const idempotency = require('./idempotencyService');
const paymentClient = require('./paymentClient');
const { applyChargeResult, PAY_ENDPOINT } = require('./paymentResultService');
const { toReservationView } = require('./reservationService');

// A card used only in RANDOM mode (the load script) where the mock ignores the number anyway.
const RANDOM_MODE_PLACEHOLDER_CARD = '4242424242424242';

// ---------------------------------------------------------------------------------------------
// POST /reservations/:id/pay   (the "two-transaction" approach of the design)
//
//   Transaction A (short):  idempotency row, lock the reservation, check owner + ACTIVE_HOLD +
//                           hold not expired (database clock), insert the payment (PENDING),
//                           reservation -> PAYMENT_PENDING.   COMMIT.
//   HTTP call to the mock:  NO transaction, NO lock. If the mock is slow, nobody else waits.
//   Transaction B (short):  the shared applyChargeResult function. Only if the mock gave a
//                           definitive answer. A timeout is "unknown": nothing changes, the units
//                           stay held, the answer is 202 and the worker finds out later.
// ---------------------------------------------------------------------------------------------
async function pay_(user, reservationId, { cardNumber, paymentMode }, idempotencyKey) {
  const random = paymentMode === 'random';
  if (random && !env.apiAllowRandomPayments) {
    throw new AppError(403, 'RANDOM_PAYMENTS_DISABLED', 'Random payment outcomes are disabled on this server');
  }
  const card = cardNumber ? normalizeCard(cardNumber) : RANDOM_MODE_PLACEHOLDER_CARD;
  const cardLast4 = cardNumber ? last4Of(cardNumber) : '0000';
  const chargeKey = chargeKeyFor(reservationId, idempotencyKey);
  // Only the LAST 4 digits take part in the request hash. The full number never leaves this function.
  const requestHash = hashRequest({ endpoint: PAY_ENDPOINT, targetId: reservationId, payload: { card_last4: cardLast4, mode: random ? 'random' : 'card' } });

  // ---------------- Transaction A
  let started;
  try {
    started = await withRetry(() => sequelize.transaction(async (transaction) => {
      const idem = await idempotency.begin(transaction, { userId: user.id, endpoint: PAY_ENDPOINT, key: idempotencyKey, requestHash });
      if (idem.replay) return { replay: idem.replay };

      const reservation = await stock.lockReservation(transaction, reservationId);
      if (!reservation) throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
      // Own reservation, but the sweep already expired it: say so clearly (instead of a generic state error).
      if (reservation.status === R.EXPIRED && reservation.user_id === user.id) {
        throw new AppError(409, 'HOLD_EXPIRED', 'Your hold has expired. The units went back to stock.');
      }
      assertCan(user, 'reservations:pay', reservation); // role -> owner (404) -> ACTIVE_HOLD (409)

      // The exact-moment race with expiry is decided HERE: we hold the reservation lock, and the
      // database clock says whether the hold is still valid. (The worker can only expire an
      // ACTIVE_HOLD, and it needs the same lock.)
      if (!(await pay.holdStillValid(transaction, reservationId))) {
        throw new AppError(409, 'HOLD_EXPIRED', 'Your hold has expired. The units are being released.');
      }

      const payment = await pay.insertPayment(transaction, { reservationId, chargeKey, cardLast4 });
      assertReservationTransition(R.ACTIVE_HOLD, R.PAYMENT_PENDING);
      const pending = await stock.setReservationStatus(transaction, reservationId, R.ACTIVE_HOLD, R.PAYMENT_PENDING);
      await stock.insertEvent(transaction, { reservationId, from: R.ACTIVE_HOLD, to: R.PAYMENT_PENDING, reason: 'Payment started' });
      return { payment, reservation: toReservationView(pending) };
    }));
  } catch (err) {
    // The same key is already being processed (double click): answer with the current state.
    if (err instanceof AppError && err.code === 'IDEMPOTENCY_IN_PROGRESS') return currentState(user, reservationId, chargeKey);
    throw err;
  }
  if (started.replay) return { status: started.replay.status, body: started.replay.body, replayed: true };

  // ---------------- the external call: outside every transaction
  const call = await paymentClient.createCharge({
    chargeKey, reservationId, amount: started.payment.amount, cardNumber: card, random,
  });
  const outcome = call.kind === 'result' ? outcomeFromCharge(call.charge) : null;

  if (!outcome) {
    // Timeout, mock down, 5xx or "still pending": the outcome is UNKNOWN. We do NOT decline and
    // we do NOT release. The worker's reconciliation job asks the mock again.
    logger.warn({ reservationId, paymentId: started.payment.id, provider: call.kind }, 'payment outcome unknown; units stay held');
    return { ...buildPayResponse(started.payment, started.reservation), replayed: false };
  }

  // ---------------- Transaction B
  const applied = await applyChargeResult(started.payment.id, outcome, { source: 'api' });
  if (applied.action === 'amount_mismatch') {
    logger.error({ paymentId: started.payment.id, reservationId }, 'provider amount differs from the amount requested; not confirming');
    return { ...buildPayResponse(started.payment, started.reservation), replayed: false };
  }
  if (applied.response) return { ...applied.response, replayed: false };
  return { ...buildPayResponse(applied.payment, applied.reservation), replayed: false };
}

// A duplicate request while the first one is still running. 202 + what we know right now
// (or the final answer if it has just finished). Read-only: it changes nothing.
async function currentState(user, reservationId, chargeKey) {
  const payment = await pay.paymentByChargeKey(null, chargeKey);
  const [row] = await sequelize.query(
    'SELECT id, deal_id, user_id, quantity, status, expires_at, created_at FROM reservations WHERE id = $1::int AND user_id = $2::int',
    { bind: [reservationId, user.id], type: QueryTypes.SELECT },
  );
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
  const reservation = toReservationView(row);
  if (!payment) return { status: 202, body: { message: 'This payment request is being processed.', reservation }, replayed: true };
  return { ...buildPayResponse(payment, reservation), replayed: true };
}

module.exports = { pay: pay_ };
