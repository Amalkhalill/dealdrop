'use strict';

// ---------------------------------------------------------------------------------------------
// Payment SQL. Same rules as stock.sql.js: parameterized, always run ON the caller's transaction.
// LOCK ORDER everywhere payments are touched:  reservation row  ->  payment row  ->  deal row.
// (Pay, the shared result function, cancel and expiry all start with the reservation, so they
// can queue behind each other but never deadlock.)
// ---------------------------------------------------------------------------------------------

const { QueryTypes } = require('sequelize');
const { sequelize } = require('../src/db/sequelize');

const PAYMENT_COLUMNS = 'id, reservation_id, charge_key, amount, card_last4, status, failure_reason, poll_attempts, check_failures, resolved_at, created_at';

const SQL = {
  // Is the hold still valid? Judged by the DATABASE clock, on the row the caller has locked.
  holdStillValid: 'SELECT (expires_at > clock_timestamp()) AS valid FROM reservations WHERE id = $1::int',

  // The amount is computed here from the deal's price and the reservation's quantity. The client
  // never sends an amount, so nobody can pay less by editing the request.
  insertPayment: `
    INSERT INTO payments (reservation_id, charge_key, amount, card_last4)
    SELECT r.id, $2::text, (d.deal_price * r.quantity)::numeric(10,2), $3::text
      FROM reservations r JOIN deals d ON d.id = r.deal_id
     WHERE r.id = $1::int
    RETURNING ${PAYMENT_COLUMNS}`,

  paymentReservationId: 'SELECT reservation_id FROM payments WHERE id = $1::int',

  lockPayment: `
    SELECT ${PAYMENT_COLUMNS},
           EXTRACT(EPOCH FROM (clock_timestamp() - created_at))::int AS age_seconds
      FROM payments WHERE id = $1::int
       FOR UPDATE`,

  paymentByChargeKey: `SELECT ${PAYMENT_COLUMNS} FROM payments WHERE charge_key = $1::text`,

  // Caller holds the payment row lock. next_check_at = now so the worker looks again soon
  // (that is what makes an "approved after release" payment get refunded promptly).
  updatePayment: `
    UPDATE payments
       SET status = $2::text,
           failure_reason = $3::text,
           resolved_at = CASE WHEN $4::boolean THEN clock_timestamp() ELSE resolved_at END,
           next_check_at = clock_timestamp(),
           check_failures = 0
     WHERE id = $1::int
    RETURNING ${PAYMENT_COLUMNS}`,

  // HELD -> SOLD. Same atomic style as allocation: the WHERE clause refuses to make held negative.
  confirmStock: `
    UPDATE deals
       SET held_stock = held_stock - $2::int,
           sold_stock = sold_stock + $2::int,
           updated_at = now()
     WHERE id = $1::int AND held_stock >= $2::int
    RETURNING id, available_stock, held_stock, sold_stock, status`,

  // When a payment finishes, the stored answer of the pay request that started it is completed,
  // so a client retrying with the same Idempotency-Key gets the FINAL result.
  completeIdempotency: `
    UPDATE idempotency_keys
       SET status = 'COMPLETED', response_status = $4::int, response_body = $5::jsonb
     WHERE user_id = $1::int AND endpoint = $2::text AND "key" = $3::text AND status = 'PROCESSING'`,

  // Worker: take the next payment that is due, WITHOUT holding it afterwards. SKIP LOCKED lets
  // parallel workers take different payments. We push next_check_at into the future (a 30 s
  // "lease"), so a crashed worker's payment simply becomes due again by itself.
  claimDuePayment: `
    WITH due AS (
      SELECT id FROM payments
       WHERE status IN ('PENDING', 'ABANDONED') AND resolved_at IS NULL
         AND (CASE WHEN $2::int IS NULL THEN next_check_at <= clock_timestamp() ELSE id = $2::int END)
       ORDER BY next_check_at, id
       LIMIT 1
         FOR UPDATE SKIP LOCKED
    )
    UPDATE payments p
       SET next_check_at = clock_timestamp() + ($1::int * interval '1 second'),
           last_checked_at = clock_timestamp()
      FROM due
     WHERE p.id = due.id
    RETURNING p.id, p.reservation_id, p.charge_key, p.status, p.amount, p.poll_attempts, p.check_failures,
              EXTRACT(EPOCH FROM (clock_timestamp() - p.created_at))::int AS age_seconds`,

  // The provider answered "still pending": look again later, failure streak is over.
  recordStillWaiting: `
    UPDATE payments
       SET poll_attempts = poll_attempts + 1, check_failures = 0,
           next_check_at = clock_timestamp() + ($2::int * interval '1 second')
     WHERE id = $1::int AND resolved_at IS NULL`,

  // The provider could not be reached (or answered with an error): nothing about the payment
  // changes. Only the retry time moves out (exponential backoff).
  recordFailure: `
    UPDATE payments
       SET check_failures = check_failures + 1,
           next_check_at = clock_timestamp() + ($2::int * interval '1 second')
     WHERE id = $1::int AND resolved_at IS NULL
    RETURNING check_failures`,
};

const run = (sql, bind, transaction) => sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });

async function holdStillValid(transaction, reservationId) {
  const [row] = await run(SQL.holdStillValid, [reservationId], transaction);
  return Boolean(row && row.valid);
}
async function insertPayment(transaction, { reservationId, chargeKey, cardLast4 }) {
  const [row] = await run(SQL.insertPayment, [reservationId, chargeKey, cardLast4], transaction);
  return row;
}
async function paymentReservationId(transaction, paymentId) {
  const [row] = await run(SQL.paymentReservationId, [paymentId], transaction);
  return row ? row.reservation_id : null;
}
async function lockPayment(transaction, paymentId) {
  const [row] = await run(SQL.lockPayment, [paymentId], transaction);
  return row || null;
}
async function paymentByChargeKey(transaction, chargeKey) {
  const [row] = await run(SQL.paymentByChargeKey, [chargeKey], transaction);
  return row || null;
}
async function updatePayment(transaction, paymentId, { status, reason = null, resolved }) {
  const [row] = await run(SQL.updatePayment, [paymentId, status, reason, resolved], transaction);
  return row;
}
async function confirmStock(transaction, dealId, quantity) {
  const [row] = await run(SQL.confirmStock, [dealId, quantity], transaction);
  return row || null;
}
async function completeIdempotency(transaction, { userId, endpoint, key, status, body }) {
  await run(SQL.completeIdempotency, [userId, endpoint, key, status, JSON.stringify(body)], transaction);
}
// paymentId = null: the next payment that is due. paymentId = 42: exactly that payment, due or not
// (used by tests and manual reconciliation).
async function claimDuePayment(transaction, leaseSeconds, paymentId = null) {
  const [row] = await run(SQL.claimDuePayment, [leaseSeconds, paymentId], transaction);
  return row || null;
}
async function recordStillWaiting(transaction, paymentId, seconds) {
  await run(SQL.recordStillWaiting, [paymentId, seconds], transaction);
}
async function recordFailure(transaction, paymentId, seconds) {
  const [row] = await run(SQL.recordFailure, [paymentId, seconds], transaction);
  return row ? row.check_failures : null;
}

module.exports = {
  SQL, holdStillValid, insertPayment, paymentReservationId, lockPayment, paymentByChargeKey,
  updatePayment, confirmStock, completeIdempotency, claimDuePayment, recordStillWaiting, recordFailure,
};
