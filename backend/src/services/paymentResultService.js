'use strict';

const logger = require('../config/logger');
const { sequelize } = require('../db/sequelize');
const { withRetry } = require('../db/retry');
const { PAYMENT_STATUS: P, RESERVATION_STATUS: R, LEDGER_TYPE, ACTOR_TYPE } = require('../domain/constants');
const { assertReservationTransition } = require('../domain/reservationStateMachine');
const { buildPayResponse, splitChargeKey } = require('../domain/paymentRules');
const stock = require('../../sql/stock.sql');
const pay = require('../../sql/payment.sql');
const { releaseHold, toReservationView } = require('./reservationService');

const PAY_ENDPOINT = 'POST /reservations/:id/pay';

// ---------------------------------------------------------------------------------------------
// THE shared payment-result function. The API (right after the mock answers) and the worker
// (when it polls the mock later) BOTH call applyChargeResult. One code path = one set of rules.
//
// outcome = { kind: 'approved' | 'declined' | 'cancelled', reason?, amount? }
//
// It runs in ONE short transaction and never talks to the mock. Lock order:
//   reservation row -> payment row -> deal row (inside confirm / release).
// Because it locks the SAME reservation row as pay, cancel and expiry, exactly one of them
// wins a race. After the locks it RE-READS the state, so a second call with the same result
// (API + worker at the same time, or a repeated poll) finds the payment already resolved and
// changes nothing: no double confirm, no double release.
// ---------------------------------------------------------------------------------------------
async function applyChargeResult(paymentId, outcome, { source = 'unknown' } = {}) {
  const result = await withRetry(() => sequelize.transaction(async (transaction) => {
    const reservationId = await pay.paymentReservationId(transaction, paymentId);
    if (reservationId === null) throw new Error(`Payment ${paymentId} does not exist`);

    const reservation = await stock.lockReservation(transaction, reservationId);
    const payment = await pay.lockPayment(transaction, paymentId);

    const finish = async (action, paymentRow, reservationRow, { complete = true } = {}) => {
      const view = toReservationView(reservationRow);
      const response = buildPayResponse(paymentRow, view);
      if (complete && paymentRow.status !== P.PENDING) {
        const { clientKey } = splitChargeKey(paymentRow.charge_key);
        await pay.completeIdempotency(transaction, {
          userId: reservation.user_id, endpoint: PAY_ENDPOINT, key: clientKey,
          status: response.status, body: response.body,
        });
      }
      return { action, payment: paymentRow, reservation: view, response };
    };

    // ---- already finished? Then this is a repeat: change nothing.
    if ([P.APPROVED, P.DECLINED, P.REFUNDED].includes(payment.status)
        || (payment.status === P.ABANDONED && payment.resolved_at)) {
      return { action: 'already_resolved', payment, reservation: toReservationView(reservation), response: buildPayResponse(payment, toReservationView(reservation)) };
    }

    // ---- ABANDONED but not closed yet: the units were already released earlier.
    if (payment.status === P.ABANDONED) {
      if (outcome.kind === 'approved') {
        // The money WAS taken after we let go of the units: it must be refunded (by the caller,
        // outside this transaction). Stock is untouched.
        return { action: 'needs_refund', payment, reservation: toReservationView(reservation), response: null };
      }
      const closed = await pay.updatePayment(transaction, paymentId, { status: P.ABANDONED, reason: payment.failure_reason, resolved: true });
      return { action: 'closed', payment: closed, reservation: toReservationView(reservation), response: null };
    }

    // ---- payment is PENDING from here on
    if (outcome.kind === 'approved') {
      if (outcome.amount !== undefined && Number(outcome.amount).toFixed(2) !== Number(payment.amount).toFixed(2)) {
        // The provider says it charged a different amount than we asked. Never confirm on this.
        return { action: 'amount_mismatch', payment, reservation: toReservationView(reservation), response: null };
      }

      if (reservation.status === R.PAYMENT_PENDING) {
        assertReservationTransition(R.PAYMENT_PENDING, R.CONFIRMED);
        const confirmed = await stock.setReservationStatus(transaction, reservation.id, R.PAYMENT_PENDING, R.CONFIRMED);
        await stock.insertEvent(transaction, { reservationId: reservation.id, from: R.PAYMENT_PENDING, to: R.CONFIRMED, reason: 'Payment approved' });
        const deal = await pay.confirmStock(transaction, reservation.deal_id, reservation.quantity);
        if (!deal) throw new Error(`Stock invariant violated while confirming reservation ${reservation.id}`);
        await stock.insertLedger(transaction, {
          dealId: reservation.deal_id, reservationId: reservation.id, entryType: LEDGER_TYPE.CONFIRM,
          deltaAvailable: 0, deltaHeld: -reservation.quantity, deltaSold: reservation.quantity,
          actorId: null, actorType: ACTOR_TYPE.SYSTEM, reason: 'Payment approved',
        });
        const approved = await pay.updatePayment(transaction, paymentId, { status: P.APPROVED, reason: null, resolved: true });
        return finish('confirmed', approved, confirmed);
      }

      // Approved, but the reservation is no longer waiting for this payment (should not happen:
      // PAYMENT_PENDING holds are never expired). The units are not ours any more -> refund.
      const abandoned = await pay.updatePayment(transaction, paymentId, { status: P.ABANDONED, reason: 'approved_after_release', resolved: false });
      return finish('needs_refund', abandoned, reservation);
    }

    if (outcome.kind === 'declined') {
      const declined = await pay.updatePayment(transaction, paymentId, { status: P.DECLINED, reason: outcome.reason || 'declined', resolved: true });
      if (reservation.status !== R.PAYMENT_PENDING) return finish('declined', declined, reservation);

      if (await pay.holdStillValid(transaction, reservation.id)) {
        // Decline BEFORE expiry: the hold continues, the customer may try again.
        assertReservationTransition(R.PAYMENT_PENDING, R.ACTIVE_HOLD);
        const back = await stock.setReservationStatus(transaction, reservation.id, R.PAYMENT_PENDING, R.ACTIVE_HOLD);
        await stock.insertEvent(transaction, { reservationId: reservation.id, from: R.PAYMENT_PENDING, to: R.ACTIVE_HOLD, reason: `Payment declined (${declined.failure_reason}); hold continues` });
        return finish('declined_hold_continues', declined, back);
      }
      // Decline AFTER expiry: nobody is holding this any more, the units go back to stock.
      const expired = await releaseHold(transaction, reservation, {
        toStatus: R.EXPIRED, entryType: LEDGER_TYPE.EXPIRE,
        reason: `Payment declined (${declined.failure_reason}) after the hold expired`,
        actorType: ACTOR_TYPE.SYSTEM, actorId: null,
      });
      return finish('declined_released', declined, expired);
    }

    if (outcome.kind === 'cancelled') {
      // The provider CONFIRMED the charge is stopped and can never succeed: the one safe moment
      // to give up. (Called by the worker after PAYMENT_MAX_WAIT.)
      const abandoned = await pay.updatePayment(transaction, paymentId, { status: P.ABANDONED, reason: 'abandoned_after_max_wait', resolved: true });
      if (reservation.status !== R.PAYMENT_PENDING) return finish('abandoned', abandoned, reservation);
      const expired = await releaseHold(transaction, reservation, {
        toStatus: R.EXPIRED, entryType: LEDGER_TYPE.EXPIRE,
        reason: 'Payment abandoned: the provider confirmed the charge was cancelled',
        actorType: ACTOR_TYPE.SYSTEM, actorId: null,
      });
      return finish('abandoned_released', abandoned, expired);
    }

    throw new Error(`Unknown payment outcome: ${outcome.kind}`);
  }));

  logger.info({ paymentId, source, outcome: outcome.kind, action: result.action }, 'payment result applied');
  return result;
}

// After the provider confirmed the refund (called outside any transaction, then this short one).
async function markRefunded(paymentId) {
  return withRetry(() => sequelize.transaction(async (transaction) => {
    const reservationId = await pay.paymentReservationId(transaction, paymentId);
    await stock.lockReservation(transaction, reservationId);
    const payment = await pay.lockPayment(transaction, paymentId);
    if (payment.status !== P.ABANDONED || payment.resolved_at) return { changed: false, payment };
    const refunded = await pay.updatePayment(transaction, paymentId, { status: P.REFUNDED, reason: payment.failure_reason, resolved: true });
    return { changed: true, payment: refunded };
  }));
}

module.exports = { applyChargeResult, markRefunded, PAY_ENDPOINT };
