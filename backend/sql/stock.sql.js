'use strict';

// ---------------------------------------------------------------------------------------------
// The concurrency-critical SQL of DealDrop lives HERE, in one file.
//
// Rules for everything in this file:
//  * PARAMETERIZED: values travel as bind parameters ($1, $2 ...), never inside the SQL text.
//  * Every function takes the open `transaction` and runs ON it. A query that forgot the
//    transaction would use another connection and silently break the guarantees.
//  * Stock is never "read, then updated". Allocation and release are single atomic UPDATEs.
// ---------------------------------------------------------------------------------------------

const { QueryTypes } = require('sequelize');
const { sequelize } = require('../src/db/sequelize');

const SQL = {
  // Serializes parallel requests of the SAME customer for the SAME deal (other customers are
  // not blocked). Released automatically when the transaction ends. Lives in PostgreSQL, so it
  // works across any number of API instances.
  lockCustomerOnDeal: 'SELECT pg_advisory_xact_lock($1::int, $2::int)',

  // What this customer already holds, bought, or has been offered on this deal (the per-customer
  // limit counts all four: an offered unit is held for them).
  sumActiveQuantity: `
    SELECT COALESCE(SUM(quantity), 0)::int AS used
      FROM reservations
     WHERE deal_id = $1::int AND user_id = $2::int
       AND status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'OFFERED')`,

  // THE anti-overselling statement. The UPDATE takes the deal's row lock, so two requests for
  // the last unit are lined up by PostgreSQL and exactly one of them matches the WHERE clause.
  // The status flips to SOLD_OUT in the same statement. No row returned = rejected.
  allocateStock: `
    UPDATE deals
       SET available_stock = available_stock - $2::int,
           held_stock = held_stock + $2::int,
           status = CASE WHEN available_stock - $2::int = 0 THEN 'SOLD_OUT' ELSE status END,
           updated_at = now()
     WHERE id = $1::int
       AND status = 'LIVE'
       AND go_live_at <= clock_timestamp()
       AND ends_at > clock_timestamp()
       AND available_stock >= $2::int
    RETURNING id, available_stock, held_stock, status, hold_minutes, per_customer_limit`,

  // Units go back to stock (cancel, expiry, decline after expiry). A SOLD_OUT deal becomes LIVE
  // again if it has not ended, otherwise ENDED (both are designed transitions).
  releaseStock: `
    UPDATE deals
       SET available_stock = available_stock + $2::int,
           held_stock = held_stock - $2::int,
           status = CASE
                      WHEN status = 'SOLD_OUT' AND ends_at > clock_timestamp() THEN 'LIVE'
                      WHEN status = 'SOLD_OUT' THEN 'ENDED'
                      ELSE status
                    END,
           updated_at = now()
     WHERE id = $1::int AND held_stock >= $2::int
    RETURNING id, available_stock, held_stock, status`,

  // Row lock on ONE reservation. Pay, cancel, expiry and payment-result all lock this same row,
  // so exactly one of them wins. "OF r" locks only the reservation, not the deal.
  lockReservation: `
    SELECT r.id, r.deal_id, r.user_id, r.quantity, r.status, r.expires_at, r.created_at,
           d.created_by AS deal_created_by
      FROM reservations r
      JOIN deals d ON d.id = r.deal_id
     WHERE r.id = $1::int
       FOR UPDATE OF r`,

  // Next expired hold (or expired waitlist OFFER) nobody else is working on. SKIP LOCKED: if another
  // worker (or a customer pressing Cancel / Accept) holds the row, we simply move on to the next one
  // instead of waiting.
  lockNextDueHold: `
    SELECT id, deal_id, user_id, quantity, status, expires_at
      FROM reservations
     WHERE status IN ('ACTIVE_HOLD', 'OFFERED') AND expires_at <= clock_timestamp()
     ORDER BY expires_at, id
     LIMIT 1
       FOR UPDATE SKIP LOCKED`,

  insertReservation: `
    INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at)
    VALUES ($1::int, $2::int, $3::int, 'ACTIVE_HOLD', clock_timestamp() + ($4::int * interval '1 minute'))
    RETURNING id, deal_id, user_id, quantity, status, expires_at, created_at`,

  // Guarded: only changes the row if it is still in the status we expect.
  setReservationStatus: `
    UPDATE reservations SET status = $3::text
     WHERE id = $1::int AND status = $2::text
    RETURNING id, deal_id, user_id, quantity, status, expires_at, created_at`,

  insertEvent: `
    INSERT INTO reservation_events (reservation_id, from_status, to_status, reason)
    VALUES ($1::int, $2::text, $3::text, $4::text)`,

  insertLedger: `
    INSERT INTO ledger_entries
      (deal_id, reservation_id, entry_type, delta_available, delta_held, delta_sold, actor_id, actor_type, reason)
    VALUES ($1::int, $2::int, $3::text, $4::int, $5::int, $6::int, $7::int, $8::text, $9::text)`,
};

const run = (sql, bind, transaction) => sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });

async function lockCustomerOnDeal(transaction, dealId, userId) {
  await run(SQL.lockCustomerOnDeal, [dealId, userId], transaction);
}

async function sumActiveQuantity(transaction, dealId, userId) {
  const [row] = await run(SQL.sumActiveQuantity, [dealId, userId], transaction);
  return row.used;
}

async function allocateStock(transaction, dealId, quantity) {
  const rows = await run(SQL.allocateStock, [dealId, quantity], transaction);
  return rows[0] || null;
}

async function releaseStock(transaction, dealId, quantity) {
  const rows = await run(SQL.releaseStock, [dealId, quantity], transaction);
  return rows[0] || null;
}

async function lockReservation(transaction, reservationId) {
  const rows = await run(SQL.lockReservation, [reservationId], transaction);
  return rows[0] || null;
}

async function lockNextDueHold(transaction) {
  const rows = await run(SQL.lockNextDueHold, [], transaction);
  return rows[0] || null;
}

async function insertReservation(transaction, { dealId, userId, quantity, holdMinutes }) {
  const rows = await run(SQL.insertReservation, [dealId, userId, quantity, holdMinutes], transaction);
  return rows[0];
}

async function setReservationStatus(transaction, reservationId, fromStatus, toStatus) {
  const rows = await run(SQL.setReservationStatus, [reservationId, fromStatus, toStatus], transaction);
  return rows[0] || null;
}

async function insertEvent(transaction, { reservationId, from, to, reason }) {
  await run(SQL.insertEvent, [reservationId, from, to, reason], transaction);
}

async function insertLedger(transaction, entry) {
  await run(SQL.insertLedger, [
    entry.dealId, entry.reservationId, entry.entryType,
    entry.deltaAvailable, entry.deltaHeld, entry.deltaSold,
    entry.actorId === undefined ? null : entry.actorId, entry.actorType, entry.reason,
  ], transaction);
}

module.exports = {
  SQL,
  lockCustomerOnDeal,
  sumActiveQuantity,
  allocateStock,
  releaseStock,
  lockReservation,
  lockNextDueHold,
  insertReservation,
  setReservationStatus,
  insertEvent,
  insertLedger,
};
