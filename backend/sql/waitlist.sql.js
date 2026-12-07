'use strict';

// ---------------------------------------------------------------------------------------------
// The waitlist SQL. Same rules as sql/stock.sql.js: parameterized, and every function runs ON the
// caller's open transaction so locks and writes commit (or roll back) together.
// ---------------------------------------------------------------------------------------------

const { QueryTypes } = require('sequelize');
const { sequelize } = require('../src/db/sequelize');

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
           u.id AS user_id, u.name AS user_name, u.email AS user_email,
           CASE WHEN w.status = 'WAITING'
                THEN COUNT(*) FILTER (WHERE w.status = 'WAITING') OVER (ORDER BY w.id)
           END::int AS position
      FROM waitlist_entries w
      JOIN users u ON u.id = w.user_id
     WHERE w.deal_id = $1::int AND w.status IN ('WAITING', 'OFFERED')
     ORDER BY w.id`,

  myActiveEntry: `
    SELECT id, deal_id, user_id, status, offer_reservation_id, created_at, offered_at, resolved_at
      FROM waitlist_entries
     WHERE deal_id = $1::int AND user_id = $2::int AND status IN ('WAITING', 'OFFERED')`,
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
};
