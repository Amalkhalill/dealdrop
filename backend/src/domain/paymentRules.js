'use strict';

// Pure payment rules: no database, no HTTP. Easy to unit-test.

// Charge key = "<reservationId>:<clientKey>". The reservation id is part of it, so two different
// reservations can never collide on the mock, even if a client re-uses an Idempotency-Key.
function chargeKeyFor(reservationId, clientKey) {
  return `${reservationId}:${clientKey}`;
}

function splitChargeKey(chargeKey) {
  const at = chargeKey.indexOf(':');
  return { reservationId: Number(chargeKey.slice(0, at)), clientKey: chargeKey.slice(at + 1) };
}

const normalizeCard = (raw) => String(raw).replace(/[\s-]/g, '');
const isPlausibleCard = (raw) => /^[0-9]{12,19}$/.test(normalizeCard(raw));
const last4Of = (raw) => normalizeCard(raw).slice(-4);

// Wait before the next look when the provider could not be reached: 5 s, 10 s, 20 s, 40 s,
// then never more than 60 s. (Exponential backoff with a ceiling.)
function backoffSeconds(failures) {
  const n = Math.max(1, failures);
  return Math.min(5 * 2 ** (n - 1), 60);
}

// Is this payment older than PAYMENT_MAX_WAIT? (ageSeconds comes from the DATABASE clock.)
const isPastMaxWait = (ageSeconds, maxWaitMinutes) => ageSeconds >= maxWaitMinutes * 60;

// A charge the mock does not know. Only after the grace period do we conclude "never submitted".
const isPastGrace = (ageSeconds, graceSeconds) => ageSeconds >= graceSeconds;

// Which HTTP answer does a payment in this state deserve? (The same function builds the body
// that is stored for idempotent replays.)
function buildPayResponse(payment, reservation) {
  const paymentView = {
    id: payment.id,
    status: payment.status,
    amount: Number(payment.amount).toFixed(2),
    card_last4: payment.card_last4,
    failure_reason: payment.failure_reason || null,
  };
  const base = { payment: paymentView, reservation };
  switch (payment.status) {
    case 'APPROVED':
      return { status: 200, body: base };
    case 'PENDING':
      return { status: 202, body: { ...base, message: 'The payment result is not known yet. Your units stay on hold. Check My reservations.' } };
    case 'DECLINED':
      return {
        status: 402,
        body: {
          error: {
            code: 'PAYMENT_DECLINED',
            message: reservation.status === 'EXPIRED'
              ? 'The payment was declined and the hold has expired. The units went back to stock.'
              : 'The payment was declined. Your hold is still active: you can try again with a new attempt.',
            details: [{ reason: payment.failure_reason || 'declined' }],
          },
          ...base,
        },
      };
    default: // ABANDONED, REFUNDED
      return {
        status: 402,
        body: {
          error: { code: 'PAYMENT_FAILED', message: 'The payment could not be completed. The units went back to stock.', details: [{ reason: payment.failure_reason || 'abandoned' }] },
          ...base,
        },
      };
  }
}

// Translate the mock's charge status into a decision for DealDrop.
//   approved                  -> money was taken
//   declined / rejected       -> definitive "no" (insufficient funds, invalid card ...)
//   cancelled                 -> the provider confirmed the charge was stopped and can never succeed
//   pending / anything else   -> NOT a result: we do not know yet (returns null)
// A timeout is never turned into a decline anywhere in DealDrop: only the provider's own answer counts.
function outcomeFromCharge(charge) {
  if (!charge) return null;
  switch (charge.status) {
    case 'approved': return { kind: 'approved', amount: charge.amount };
    case 'declined': return { kind: 'declined', reason: charge.failure_reason || 'declined' };
    case 'rejected': return { kind: 'declined', reason: charge.failure_reason || 'invalid_card' };
    case 'cancelled': return { kind: 'cancelled', reason: 'cancelled' };
    default: return null;
  }
}

module.exports = {
  outcomeFromCharge,
  chargeKeyFor, splitChargeKey, normalizeCard, isPlausibleCard, last4Of,
  backoffSeconds, isPastMaxWait, isPastGrace, buildPayResponse,
};
