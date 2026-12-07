'use strict';

const AppError = require('../errors/AppError');
const logger = require('../config/logger');
const { sequelize, Deal } = require('../models');
const { assertCan } = require('../policies');
const { ROLES, WAITLIST_STATUS } = require('../domain/constants');
const { hashRequest } = require('../domain/idempotency');
const { decideJoin, decideLimit } = require('../domain/waitlistRules');
const { withRetry } = require('../db/retry');
const { databaseNow } = require('../db/clock');
const stock = require('../../sql/stock.sql');
const waitlist = require('../../sql/waitlist.sql');
const idempotency = require('./idempotencyService');

const JOIN_ENDPOINT = 'POST /deals/:id/waitlist';
const LEAVE_ENDPOINT = 'DELETE /deals/:id/waitlist';

// What the API shows for one entry. `position` is only meaningful while WAITING.
function toEntryView(row, position = null) {
  return {
    id: row.id,
    deal_id: row.deal_id,
    status: row.status,
    position: row.status === WAITLIST_STATUS.WAITING ? position : null,
    offer_reservation_id: row.offer_reservation_id,
    offer_expires_at: row.offer_expires_at || null, // when the exclusive window of an OFFERED entry ends
    created_at: row.created_at,
    offered_at: row.offered_at,
    resolved_at: row.resolved_at,
  };
}

async function loadDealOrThrow(dealId) {
  const deal = await Deal.findByPk(dealId);
  if (!deal) throw new AppError(404, 'NOT_FOUND', 'Deal not found');
  return deal;
}

function throwIfNot(decision) {
  if (!decision.ok) throw new AppError(decision.status, decision.code, decision.message, decision.details);
}

// ---------------------------------------------------------------- join
// ONE transaction. Lock order (same direction as reserve, so no deadlock cycle is possible):
//   idempotency row -> advisory lock (this customer + this deal) -> advisory lock (this deal's queue)
//   -> deal row (shared) -> new entry
async function join(user, dealId, idempotencyKey) {
  // Early checks on an unlocked read: role (customers only) and visibility (drafts look non-existent).
  // The things that can change - the deal's status and the customer's holds - are re-checked below, after locking.
  assertCan(user, 'waitlist:join', await loadDealOrThrow(dealId));

  const requestHash = hashRequest({ endpoint: JOIN_ENDPOINT, targetId: dealId, payload: {} });

  return withRetry(() => sequelize.transaction(async (transaction) => {
    const idem = await idempotency.begin(transaction, {
      userId: user.id, endpoint: JOIN_ENDPOINT, key: idempotencyKey, requestHash,
    });
    if (idem.replay) return { status: idem.replay.status, body: idem.replay.body, replayed: true };

    // Same customer + same deal are handled one at a time (two tabs, double click, two keys).
    await stock.lockCustomerOnDeal(transaction, dealId, user.id);
    // Joins of one deal run one at a time, so the queue order equals the commit order and the
    // position we report is exact.
    await waitlist.lockDealQueue(transaction, dealId);

    const deal = await waitlist.lockDealShared(transaction, dealId);
    if (!deal) throw new AppError(404, 'NOT_FOUND', 'Deal not found');
    assertCan(user, 'waitlist:join', deal);
    throwIfNot(decideJoin(deal));

    const existing = await waitlist.lockActiveEntry(transaction, dealId, user.id);
    if (existing) {
      throw new AppError(409, 'ALREADY_WAITLISTED', 'You are already on the waitlist of this deal', [
        { entry_id: existing.id, status: existing.status },
      ]);
    }

    const used = await stock.sumActiveQuantity(transaction, dealId, user.id);
    throwIfNot(decideLimit({ used, limit: deal.per_customer_limit }));

    const entry = await waitlist.insertEntry(transaction, dealId, user.id);
    const position = await waitlist.positionOf(transaction, dealId, entry.id);
    const queueLength = await waitlist.queueLength(transaction, dealId);

    const body = { entry: toEntryView(entry, position), queue_length: queueLength };
    await idempotency.complete(transaction, idem.id, 201, body);
    logger.info({ dealId, entryId: entry.id, userId: user.id, position }, 'joined waitlist');
    return { status: 201, body, replayed: false };
  }));
}

// ---------------------------------------------------------------- leave
// A customer leaves the queue (only while WAITING; an active offer is declined, not "left").
async function leave(user, dealId, idempotencyKey) {
  assertCan(user, 'waitlist:leave', await loadDealOrThrow(dealId));

  const requestHash = hashRequest({ endpoint: LEAVE_ENDPOINT, targetId: dealId, payload: {} });

  return withRetry(() => sequelize.transaction(async (transaction) => {
    const idem = await idempotency.begin(transaction, {
      userId: user.id, endpoint: LEAVE_ENDPOINT, key: idempotencyKey, requestHash,
    });
    if (idem.replay) return { status: idem.replay.status, body: idem.replay.body, replayed: true };

    const entry = await waitlist.lockActiveEntry(transaction, dealId, user.id);
    if (!entry) throw new AppError(404, 'NOT_FOUND', 'You are not on the waitlist of this deal');
    if (entry.status !== WAITLIST_STATUS.WAITING) {
      throw new AppError(409, 'INVALID_STATE', 'You have an active offer. Accept or decline the offer instead of leaving the queue');
    }

    const cancelled = await waitlist.cancelEntry(transaction, entry.id);
    if (!cancelled) throw new AppError(409, 'INVALID_STATE', 'The waitlist entry changed while it was being processed');

    const body = { entry: toEntryView(cancelled), queue_length: await waitlist.queueLength(transaction, dealId) };
    await idempotency.complete(transaction, idem.id, 200, body);
    logger.info({ dealId, entryId: entry.id, userId: user.id }, 'left waitlist');
    return { status: 200, body, replayed: false };
  }));
}

// ---------------------------------------------------------------- read
// Customer: only their own entry and its position (never anyone else's name or email).
// Staff: the whole queue with names (Admin: any deal; Deal Manager: own deals only).
async function getWaitlist(user, dealId) {
  const deal = await loadDealOrThrow(dealId);
  assertCan(user, 'waitlist:view', deal);

  if (user.role === ROLES.CUSTOMER) {
    const mine = await waitlist.myActiveEntry(dealId, user.id);
    const position = mine && mine.status === WAITLIST_STATUS.WAITING
      ? await waitlist.positionOf(undefined, dealId, mine.id)
      : null;
    return {
      entry: mine ? toEntryView(mine, position) : null,
      queue_length: await waitlist.queueLength(undefined, dealId),
      server_time: await databaseNow(),
    };
  }

  const rows = await waitlist.activeEntriesWithUsers(dealId);
  return {
    queue_length: rows.filter((r) => r.status === WAITLIST_STATUS.WAITING).length,
    entries: rows.map((r) => ({
      id: r.id,
      status: r.status,
      position: r.position,
      offer_reservation_id: r.offer_reservation_id,
      offer_expires_at: r.offer_expires_at || null,
      created_at: r.created_at,
      offered_at: r.offered_at,
      user: { id: r.user_id, name: r.user_name, email: r.user_email },
    })),
    server_time: await databaseNow(),
  };
}

module.exports = { join, leave, getWaitlist, toEntryView };
