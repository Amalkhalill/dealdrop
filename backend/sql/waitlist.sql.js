'use strict';

// ---------------------------------------------------------------------------------------------
// The waitlist SQL. Same rules as sql/stock.sql.js: parameterized, and every function runs ON the
// caller's open transaction so locks and writes commit (or roll back) together.
// ---------------------------------------------------------------------------------------------

const { QueryTypes } = require('sequelize');
const { sequelize } = require('../src/db/sequelize');
const { describe, KIND } = require('../src/domain/notificationMessages');

const SQL = {
  // Joins to the SAME deal go through here one at a time (key = deal id, 0; customer locks use
  // (deal id, user id) with user ids >= 1, so the two kinds never collide). Without it two people
  // joining at the same instant could not see each other's uncommitted rows: both would be told
  // "position 1", and a later row could become visible before an earlier one (queue order must
  // follow commit order). The lock lasts only for this short transaction.
  lockDealQueue: 'SELECT pg_advisory_xact_lock($1::int, 0)',

  // Reads the deal and takes a SHARED row lock until the transaction ends. A release of stock
  // (which UPDATEs the deal row) must wait for us, so "is the deal still sold out?" cannot change
  // between our check and our INSERT. Several people joining at once do not block each other.
  lockDealShared: `
    SELECT id, status, created_by, per_customer_limit,
           (ends_at > clock_timestamp()) AS not_over
      FROM deals WHERE id = $1::int
       FOR SHARE`,

  // This customer's active entry (waiting or holding an offer) on this deal, row-locked.
  lockActiveEntry: `
    SELECT id, deal_id, user_id, status, offer_reservation_id, created_at, offered_at, resolved_at
      FROM waitlist_entries
     WHERE deal_id = $1::int AND user_id = $2::int AND status IN ('WAITING', 'OFFERED')
       FOR UPDATE`,

  insertEntry: `
    INSERT INTO waitlist_entries (deal_id, user_id) VALUES ($1::int, $2::int)
    RETURNING id, deal_id, user_id, status, offer_reservation_id, created_at, offered_at, resolved_at`,

  // Guarded: only a WAITING entry can be cancelled by its owner.
  cancelEntry: `
    UPDATE waitlist_entries
       SET status = 'CANCELLED', resolved_at = clock_timestamp()
     WHERE id = $1::int AND status = 'WAITING'
    RETURNING id, deal_id, user_id, status, offer_reservation_id, created_at, offered_at, resolved_at`,

  // 1 = first in line. Counts the WAITING entries up to and including this one.
  positionOf: `
    SELECT COUNT(*)::int AS position FROM waitlist_entries
     WHERE deal_id = $1::int AND status = 'WAITING' AND id <= $2::int`,

  queueLength: `
    SELECT COUNT(*)::int AS length FROM waitlist_entries
     WHERE deal_id = $1::int AND status = 'WAITING'`,

  // Staff view: everyone still in play, in queue order. Only staff ever receive names and emails.
  activeEntriesWithUsers: `
    SELECT w.id, w.deal_id, w.status, w.offer_reservation_id, w.created_at, w.offered_at,
           r.expires_at AS offer_expires_at,
           u.id AS user_id, u.name AS user_name, u.email AS user_email,
           CASE WHEN w.status = 'WAITING'
                THEN COUNT(*) FILTER (WHERE w.status = 'WAITING') OVER (ORDER BY w.id)
           END::int AS position
      FROM waitlist_entries w
      JOIN users u ON u.id = w.user_id
      LEFT JOIN reservations r ON r.id = w.offer_reservation_id
     WHERE w.deal_id = $1::int AND w.status IN ('WAITING', 'OFFERED')
     ORDER BY w.id`,

  myActiveEntry: `
    SELECT w.id, w.deal_id, w.user_id, w.status, w.offer_reservation_id, w.created_at, w.offered_at, w.resolved_at,
           r.expires_at AS offer_expires_at
      FROM waitlist_entries w
      LEFT JOIN reservations r ON r.id = w.offer_reservation_id
     WHERE w.deal_id = $1::int AND w.user_id = $2::int AND w.status IN ('WAITING', 'OFFERED')`,

  // ================================ Batch 14: offers ================================

  // THE lock of the release path. Takes the deal row EXCLUSIVELY (this conflicts with the shared
  // lock every join holds), and only AFTER it is held do we read the queue. So a join is either
  // already committed (we see it) or waits for us (and then sees the new state of the deal).
  lockDealForUpdate: `
    SELECT id, status, per_customer_limit,
           (ends_at > clock_timestamp()) AS not_over
      FROM deals WHERE id = $1::int
       FOR UPDATE`,

  // First customer in line. FOR UPDATE: nobody else can offer the same entry, and a customer who
  // is leaving the queue at this moment makes us wait for that (short) transaction.
  lockNextWaiter: `
    SELECT id, user_id FROM waitlist_entries
     WHERE deal_id = $1::int AND status = 'WAITING'
     ORDER BY id LIMIT 1
       FOR UPDATE`,

  anyWaiting: `
    SELECT EXISTS (SELECT 1 FROM waitlist_entries WHERE deal_id = $1::int AND status = 'WAITING') AS waiting`,

  closeEntry: `
    UPDATE waitlist_entries
       SET status = 'CLOSED', close_reason = $2::text, resolved_at = clock_timestamp()
     WHERE id = $1::int AND status = 'WAITING'
    RETURNING id`,

  // The offered unit: a real reservation of ONE unit in status OFFERED. The unit is already
  // counted as held (it was held by the reservation that was just released), so the deal's
  // counters do not change.
  insertOffer: `
    INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at)
    VALUES ($1::int, $2::int, 1, 'OFFERED', clock_timestamp() + ($3::int * interval '1 minute'))
    RETURNING id, deal_id, user_id, quantity, status, expires_at, created_at`,

  markOffered: `
    UPDATE waitlist_entries
       SET status = 'OFFERED', offer_reservation_id = $2::int, offered_at = clock_timestamp()
     WHERE id = $1::int AND status = 'WAITING'
    RETURNING id`,

  // The offer ended: ACCEPTED (customer took it) or MISSED (declined or the window ran out).
  resolveByOffer: `
    UPDATE waitlist_entries
       SET status = $2::text, resolved_at = clock_timestamp()
     WHERE offer_reservation_id = $1::int AND status = 'OFFERED'
    RETURNING id`,

  // Accept. The WHERE clause is the clock check: it is evaluated on the locked row, with the
  // database clock, so "accepted at the very moment it expires" has exactly one answer.
  // The new hold lasts the deal's normal hold time.
  acceptOffer: `
    UPDATE reservations r
       SET status = 'ACTIVE_HOLD',
           expires_at = clock_timestamp() + (d.hold_minutes * interval '1 minute')
      FROM deals d
     WHERE r.id = $1::int AND d.id = r.deal_id
       AND r.status = 'OFFERED' AND r.expires_at > clock_timestamp()
    RETURNING r.id, r.deal_id, r.user_id, r.quantity, r.status, r.expires_at, r.created_at`,

  dealWindow: `
    SELECT (ends_at > clock_timestamp()) AS not_over FROM deals WHERE id = $1::int`,

  // Worker sweep: nobody is left waiting on a deal that has ended.
  closeWaitingOfEndedDeals: `
    WITH closed AS (
      UPDATE waitlist_entries w
         SET status = 'CLOSED', close_reason = 'deal_ended', resolved_at = clock_timestamp()
        FROM deals d
       WHERE d.id = w.deal_id AND d.status = 'ENDED' AND w.status = 'WAITING'
      RETURNING w.id, w.user_id, w.deal_id
    ), told AS (
      INSERT INTO notifications (user_id, kind, deal_id, title, body)
      SELECT c.user_id, 'WAITLIST_CLOSED', c.deal_id, $1::text, replace($2::text, '{deal}', d.title)
        FROM closed c JOIN deals d ON d.id = c.deal_id
    )
    SELECT id FROM closed`,
};

const run = (sql, bind, transaction) => sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });

async function lockDealQueue(transaction, dealId) {
  await run(SQL.lockDealQueue, [dealId], transaction);
}

async function lockDealShared(transaction, dealId) {
  const rows = await run(SQL.lockDealShared, [dealId], transaction);
  return rows[0] || null;
}

async function lockActiveEntry(transaction, dealId, userId) {
  const rows = await run(SQL.lockActiveEntry, [dealId, userId], transaction);
  return rows[0] || null;
}

async function insertEntry(transaction, dealId, userId) {
  const rows = await run(SQL.insertEntry, [dealId, userId], transaction);
  return rows[0];
}

async function cancelEntry(transaction, entryId) {
  const rows = await run(SQL.cancelEntry, [entryId], transaction);
  return rows[0] || null;
}

async function positionOf(transaction, dealId, entryId) {
  const [row] = await run(SQL.positionOf, [dealId, entryId], transaction);
  return row.position;
}

async function queueLength(transaction, dealId) {
  const [row] = await run(SQL.queueLength, [dealId], transaction);
  return row.length;
}

async function activeEntriesWithUsers(dealId) {
  return run(SQL.activeEntriesWithUsers, [dealId], undefined);
}

async function lockDealForUpdate(transaction, dealId) {
  const rows = await run(SQL.lockDealForUpdate, [dealId], transaction);
  return rows[0] || null;
}

// The next customer in line, row-locked. If nobody is returned we double-check with a plain
// read: a customer who was cancelling at this very moment must not make us think the queue is
// empty (that would release a unit publicly while somebody is still waiting).
async function lockNextWaiter(transaction, dealId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const rows = await run(SQL.lockNextWaiter, [dealId], transaction); // eslint-disable-line no-await-in-loop
    if (rows[0]) return rows[0];
    const [{ waiting }] = await run(SQL.anyWaiting, [dealId], transaction); // eslint-disable-line no-await-in-loop
    if (!waiting) return null;
  }
  throw new Error(`Could not lock the next waiter of deal ${dealId}`);
}

async function closeEntry(transaction, entryId, reason) {
  const rows = await run(SQL.closeEntry, [entryId, reason], transaction);
  return rows[0] || null;
}

async function insertOffer(transaction, dealId, userId, minutes) {
  const rows = await run(SQL.insertOffer, [dealId, userId, minutes], transaction);
  return rows[0];
}

async function markOffered(transaction, entryId, reservationId) {
  const rows = await run(SQL.markOffered, [entryId, reservationId], transaction);
  return rows[0] || null;
}

async function resolveByOffer(transaction, reservationId, status) {
  const rows = await run(SQL.resolveByOffer, [reservationId, status], transaction);
  return rows[0] || null;
}

async function acceptOffer(transaction, reservationId) {
  const rows = await run(SQL.acceptOffer, [reservationId], transaction);
  return rows[0] || null;
}

async function dealWindow(transaction, dealId) {
  const rows = await run(SQL.dealWindow, [dealId], transaction);
  return rows[0] || null;
}

async function closeWaitingOfEndedDeals() {
  const { title, body } = describe(KIND.WAITLIST_CLOSED);
  // One statement: the entries are closed and the customers are told, or neither happens.
  return run(SQL.closeWaitingOfEndedDeals, [title, body], undefined);
}

async function myActiveEntry(dealId, userId) {
  const rows = await run(SQL.myActiveEntry, [dealId, userId], undefined);
  return rows[0] || null;
}

module.exports = {
  SQL,
  lockDealQueue,
  lockDealShared,
  lockActiveEntry,
  insertEntry,
  cancelEntry,
  positionOf,
  queueLength,
  activeEntriesWithUsers,
  myActiveEntry,
  lockDealForUpdate,
  lockNextWaiter,
  closeEntry,
  insertOffer,
  markOffered,
  resolveByOffer,
  acceptOffer,
  dealWindow,
  closeWaitingOfEndedDeals,
};
