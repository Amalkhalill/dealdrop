'use strict';

const logger = require('../config/logger');
const env = require('../config/env');
const { sequelize } = require('../db/sequelize');
const { withRetry } = require('../db/retry');
const { PAYMENT_STATUS: P } = require('../domain/constants');
const { backoffSeconds, isPastGrace, isPastMaxWait, outcomeFromCharge } = require('../domain/paymentRules');
const pay = require('../../sql/payment.sql');
const paymentClient = require('./paymentClient');
const { applyChargeResult, markRefunded } = require('./paymentResultService');

const LEASE_SECONDS = 30; // a claimed payment is not handed to another worker for this long
const POLL_SECONDS = 5;   // provider said "still pending": look again in 5 s

const inTx = (fn) => withRetry(() => sequelize.transaction(fn));

// Step 1 (short transaction): pick ONE due payment and put a 30 s "lease" on it.
const claimNext = (paymentId) => inTx((transaction) => pay.claimDuePayment(transaction, LEASE_SECONDS, paymentId));

// The provider could not be reached. NOTHING about the payment changes: the units stay held.
// Only the next look is pushed out (5 s, 10 s, 20 s, 40 s, then every 60 s) and we warn loudly.
async function providerUnavailable(claim, what) {
  const failures = await inTx((transaction) => pay.recordFailure(transaction, claim.id, backoffSeconds(claim.check_failures + 1)));
  const pastMaxWait = isPastMaxWait(claim.age_seconds, env.paymentMaxWaitMinutes);
  logger.warn({
    paymentId: claim.id, reservationId: claim.reservation_id, what, failures, ageSeconds: claim.age_seconds,
    maxWaitExceeded: pastMaxWait,
  }, pastMaxWait
    ? 'payment provider unreachable AFTER the max wait: units stay held, retrying with backoff, MANUAL RECONCILIATION MAY BE NEEDED'
    : 'payment provider unreachable: units stay held, retrying with backoff');
  return 'provider_unavailable';
}

const stillWaiting = (claim) => inTx((transaction) => pay.recordStillWaiting(transaction, claim.id, POLL_SECONDS)).then(() => 'still_pending');

async function apply(claim, outcome) {
  const result = await applyChargeResult(claim.id, outcome, { source: 'worker' });
  if (result.action === 'amount_mismatch') {
    logger.error({ paymentId: claim.id }, 'provider amount differs from the amount requested; not confirming, will retry');
    await providerUnavailable(claim, 'amount_mismatch');
    return 'amount_mismatch';
  }
  if (result.action === 'needs_refund') return refund(claim);
  return result.action;
}

// A charge was approved but the units are not ours any more -> give the money back. Idempotent:
// the mock answers "ok" again for an already refunded charge.
async function refund(claim) {
  const r = await paymentClient.refundCharge(claim.charge_key);
  if (r.kind === 'unavailable') return providerUnavailable(claim, 'refund');
  if (r.kind === 'ok') {
    await markRefunded(claim.id);
    logger.warn({ paymentId: claim.id, reservationId: claim.reservation_id }, 'late approved payment refunded');
    return 'refunded';
  }
  logger.error({ paymentId: claim.id, provider: r.kind }, 'refund refused by provider; will retry');
  return providerUnavailable(claim, `refund_${r.kind}`);
}

// PAYMENT_MAX_WAIT has passed and the charge is STILL pending. Giving up is only safe if the
// provider confirms the charge can no longer succeed, so we ASK it to cancel. If it cancels,
// we abandon and release. If it says "approved" meanwhile, we confirm. If we cannot reach it,
// we keep everything as it is.
async function giveUpIfProviderConfirms(claim) {
  const r = await paymentClient.cancelCharge(claim.charge_key);
  if (r.kind === 'unavailable') return providerUnavailable(claim, 'cancel_after_max_wait');
  if (r.kind === 'not_found') return apply(claim, { kind: 'declined', reason: 'not_submitted' });
  const outcome = outcomeFromCharge(r.charge);
  if (!outcome) return stillWaiting(claim);
  return apply(claim, outcome);
}

// paymentId is optional: reconcile exactly that payment now (tests, manual reconciliation).
async function reconcileOne(paymentId = null) {
  const claim = await claimNext(paymentId);
  if (!claim) return null;

  // Step 2: ask the provider. NO transaction is open here.
  const r = await paymentClient.getCharge(claim.charge_key);
  if (r.kind === 'unavailable') return { paymentId: claim.id, result: await providerUnavailable(claim, 'status_check') };

  if (r.kind === 'not_found') {
    if (claim.status === P.ABANDONED) return { paymentId: claim.id, result: await apply(claim, { kind: 'declined', reason: 'not_submitted' }) };
    if (!isPastGrace(claim.age_seconds, env.paymentNotSubmittedGraceSeconds)) return { paymentId: claim.id, result: await stillWaiting(claim) };
    // Never reached the provider (grace period over): a definitive "nothing was charged".
    return { paymentId: claim.id, result: await apply(claim, { kind: 'declined', reason: 'not_submitted' }) };
  }

  const { charge } = r;
  if (charge.status === 'refunded') {
    if (claim.status === P.ABANDONED) {
      await markRefunded(claim.id);
      return { paymentId: claim.id, result: 'refunded' };
    }
    logger.error({ paymentId: claim.id }, 'a payment we consider PENDING shows as refunded at the provider; needs manual review');
    return { paymentId: claim.id, result: await providerUnavailable(claim, 'unexpected_refunded') };
  }
  if (charge.status === 'approved' && claim.status === P.ABANDONED) {
    return { paymentId: claim.id, result: await refund(claim) };
  }

  const outcome = outcomeFromCharge(charge);
  if (outcome) return { paymentId: claim.id, result: await apply(claim, outcome) };

  // Still pending at the provider.
  if (claim.status === P.PENDING && isPastMaxWait(claim.age_seconds, env.paymentMaxWaitMinutes)) {
    logger.warn({ paymentId: claim.id, ageSeconds: claim.age_seconds }, 'payment still pending after max wait; asking the provider to cancel');
    return { paymentId: claim.id, result: await giveUpIfProviderConfirms(claim) };
  }
  return { paymentId: claim.id, result: await stillWaiting(claim) };
}

async function reconcileDuePayments({ max = 50, budgetMs = 4000 } = {}) {
  const startedAt = Date.now();
  const results = [];
  while (results.length < max && Date.now() - startedAt < budgetMs) {
    const one = await reconcileOne(); // eslint-disable-line no-await-in-loop
    if (!one) break;
    results.push(one);
  }
  return { results };
}

module.exports = { reconcileOne, reconcileDuePayments };
