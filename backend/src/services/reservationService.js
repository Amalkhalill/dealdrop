'use strict';

const { QueryTypes } = require('sequelize');
const AppError = require('../errors/AppError');
const logger = require('../config/logger');
const { sequelize, Deal, Reservation, ReservationEvent, Payment, User } = require('../models');
const { assertCan } = require('../policies');
const { RESERVATION_STATUS: R, LEDGER_TYPE, ACTOR_TYPE, ROLES, WAITLIST_STATUS } = require('../domain/constants');
const { assertReservationTransition } = require('../domain/reservationStateMachine');
const { hashRequest } = require('../domain/idempotency');
const { withRetry } = require('../db/retry');
const { databaseNow } = require('../db/clock');
const stock = require('../../sql/stock.sql');
const waitlist = require('../../sql/waitlist.sql');
const notifications = require('../../sql/notifications.sql');
const { KIND } = require('../domain/notificationMessages');
const { handOverReleasedUnits } = require('./waitlistHandoff');
const idempotency = require('./idempotencyService');

const RESERVE_ENDPOINT = 'POST /deals/:id/reservations';

function toReservationView(row) {
  return {
    id: row.id,
    deal_id: row.deal_id,
    user_id: row.user_id,
    quantity: row.quantity,
    status: row.status,
    expires_at: row.expires_at,
    created_at: row.created_at,
  };
}

// Allocation returned no row. Explain WHY, so the customer gets a clear message.
async function explainAllocationFailure(transaction, dealId, quantity) {
  const [deal] = await sequelize.query(
    `SELECT status, available_stock,
            (go_live_at <= clock_timestamp()) AS started,
            (ends_at > clock_timestamp()) AS not_over
       FROM deals WHERE id = $1::int`,
    { bind: [dealId], transaction, type: QueryTypes.SELECT },
  );
  if (!deal) return new AppError(404, 'NOT_FOUND', 'Deal not found');
  if (deal.status === 'SOLD_OUT') return new AppError(409, 'SOLD_OUT', 'This deal is sold out');
  if (deal.status !== 'LIVE' || !deal.started || !deal.not_over) {
    return new AppError(409, 'DEAL_NOT_LIVE', 'This deal is not live right now');
  }
  if (deal.available_stock <= 0) return new AppError(409, 'SOLD_OUT', 'This deal is sold out');
  return new AppError(409, 'INSUFFICIENT_STOCK', `Only ${deal.available_stock} unit(s) left`, [
    { available: deal.available_stock, requested: quantity },
  ]);
}

// ---------------------------------------------------------------- reserve
// ONE transaction. Lock order (always the same, so no deadlock cycle is possible):
//   idempotency row -> advisory lock (customer + deal) -> deal row (the allocation UPDATE)
//   -> new reservation row -> ledger row
async function reserve(user, dealId, quantity, idempotencyKey) {
  const deal = await Deal.findByPk(dealId);
  if (!deal) throw new AppError(404, 'NOT_FOUND', 'Deal not found');
  assertCan(user, 'reservations:create', deal); // customers only; drafts look non-existent (404)

  const requestHash = hashRequest({ endpoint: RESERVE_ENDPOINT, targetId: dealId, payload: { quantity } });

  return withRetry(() => sequelize.transaction(async (transaction) => {
    const idem = await idempotency.begin(transaction, {
      userId: user.id, endpoint: RESERVE_ENDPOINT, key: idempotencyKey, requestHash,
    });
    if (idem.replay) return { status: idem.replay.status, body: idem.replay.body, replayed: true };

    await stock.lockCustomerOnDeal(transaction, dealId, user.id);
    const alreadyHeld = await stock.sumActiveQuantity(transaction, dealId, user.id);

    const allocated = await stock.allocateStock(transaction, dealId, quantity);
    if (!allocated) throw await explainAllocationFailure(transaction, dealId, quantity);

    // The limit comes from the row we just locked (it cannot change under us). Throwing here
    // rolls the allocation back, so a refused request never costs any stock.
    if (alreadyHeld + quantity > allocated.per_customer_limit) {
      throw new AppError(409, 'LIMIT_REACHED', `You can hold at most ${allocated.per_customer_limit} unit(s) of this deal`, [
        { limit: allocated.per_customer_limit, already_reserved: alreadyHeld, requested: quantity },
      ]);
    }

    const reservation = await stock.insertReservation(transaction, {
      dealId, userId: user.id, quantity, holdMinutes: allocated.hold_minutes,
    });
    await stock.insertEvent(transaction, { reservationId: reservation.id, from: null, to: R.ACTIVE_HOLD, reason: 'Reservation created' });
    await stock.insertLedger(transaction, {
      dealId,
      reservationId: reservation.id,
      entryType: LEDGER_TYPE.RESERVE,
      deltaAvailable: -quantity,
      deltaHeld: quantity,
      deltaSold: 0,
      actorId: user.id,
      actorType: ACTOR_TYPE.USER,
      reason: `Customer reserved ${quantity} unit(s)`,
    });

    const body = { reservation: toReservationView(reservation) };
    await idempotency.complete(transaction, idem.id, 201, body);
    return { status: 201, body, replayed: false };
  }));
}

// ---------------------------------------------------------------- release (shared)
// Used by cancel, by expiry, by the shared payment-result function ("declined after expiry" /
// "abandoned") and by declining / missing a waitlist offer.
// The caller already holds the reservation row lock. Everything below happens in the caller's
// transaction, so reservation status, event, deal counters, waitlist and ledger commit together or not at all.
//
// Lock order (always the same): reservation (caller) -> deal row (exclusive) -> waitlist entries.
// The deal row is locked BEFORE the waitlist is read. A join holds a shared lock on the same row, so
// a customer who is joining right now is either already in the queue when we read it, or has to wait
// until we are done and then sees the new state of the deal. Nobody is missed.
//
// The released units are offered to the waitlist first (see waitlistHandoff.js); only units nobody
// is waiting for go back to public stock (and a SOLD_OUT deal becomes LIVE again).
async function releaseHold(transaction, reservation, { toStatus, entryType, reason, actorType, actorId }) {
  assertReservationTransition(reservation.status, toStatus);

  const updated = await stock.setReservationStatus(transaction, reservation.id, reservation.status, toStatus);
  if (!updated) throw new AppError(409, 'INVALID_STATE', 'The reservation changed while it was being processed');

  await stock.insertEvent(transaction, { reservationId: reservation.id, from: reservation.status, to: toStatus, reason });

  const deal = await waitlist.lockDealForUpdate(transaction, reservation.deal_id);
  if (!deal) throw new Error(`Deal ${reservation.deal_id} not found while releasing reservation ${reservation.id}`);

  // A declined or missed offer ends the customer's turn: they leave the queue (they may join again, at the end).
  if (reservation.status === R.OFFERED) {
    await waitlist.resolveByOffer(transaction, reservation.id, WAITLIST_STATUS.MISSED);
    if (toStatus === R.EXPIRED) {
      await notifications.notify(transaction, { userId: reservation.user_id, kind: KIND.OFFER_EXPIRED, dealId: reservation.deal_id, reservationId: reservation.id });
    }
  }

  await stock.insertLedger(transaction, {
    dealId: reservation.deal_id,
    reservationId: reservation.id,
    entryType,
    deltaAvailable: reservation.quantity,
    deltaHeld: -reservation.quantity,
    deltaSold: 0,
    actorId,
    actorType,
    reason,
  });

  const handedOver = await handOverReleasedUnits(transaction, deal, reservation.quantity);
  const toPublic = reservation.quantity - handedOver;
  if (toPublic > 0) {
    const released = await stock.releaseStock(transaction, reservation.deal_id, toPublic);
    if (!released) throw new Error(`Stock invariant violated while releasing reservation ${reservation.id}`);
  }
  return updated;
}

// ---------------------------------------------------------------- cancel
async function cancelReservation(user, reservationId) {
  return withRetry(() => sequelize.transaction(async (transaction) => {
    const reservation = await stock.lockReservation(transaction, reservationId);
    if (!reservation) throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
    assertCan(user, 'reservations:cancel', reservation); // role -> owner (404) -> must be ACTIVE_HOLD (409)

    const updated = await releaseHold(transaction, reservation, {
      toStatus: R.CANCELLED,
      entryType: LEDGER_TYPE.RELEASE,
      reason: 'Cancelled by customer',
      actorType: ACTOR_TYPE.USER,
      actorId: user.id,
    });
    logger.info({ reservationId, actor: user.id }, 'reservation cancelled');
    return { reservation: toReservationView(updated) };
  }));
}

// ---------------------------------------------------------------- expiry (called by the worker)
// Expired holds AND expired waitlist offers. One reservation per transaction, with SKIP LOCKED: parallel workers (or a customer pressing
// Cancel at the same instant) never release the same units twice.
async function expireOneDueHold() {
  return withRetry(() => sequelize.transaction(async (transaction) => {
    const hold = await stock.lockNextDueHold(transaction);
    if (!hold) return null;
    // Re-checked after the lock (PostgreSQL also re-evaluates the WHERE on the locked row).
    if (hold.status !== R.ACTIVE_HOLD && hold.status !== R.OFFERED) return { id: hold.id, skipped: true };

    await releaseHold(transaction, hold, {
      toStatus: R.EXPIRED,
      entryType: LEDGER_TYPE.EXPIRE,
      reason: hold.status === R.OFFERED ? 'Waitlist offer expired' : 'Hold expired',
      actorType: ACTOR_TYPE.SYSTEM,
      actorId: null,
    });
    return { id: hold.id, skipped: false };
  }));
}

async function expireDueHolds({ max = 500, budgetMs = 3000 } = {}) {
  const startedAt = Date.now();
  const expired = [];
  while (expired.length < max && Date.now() - startedAt < budgetMs) {
    const result = await expireOneDueHold(); // eslint-disable-line no-await-in-loop
    if (!result) break;
    if (!result.skipped) expired.push(result.id);
  }
  if (expired.length > 0) logger.info({ count: expired.length, reservationIds: expired }, 'holds expired');
  return { expired };
}

// ---------------------------------------------------------------- read
const DEAL_ATTRIBUTES = ['id', 'title', 'status', 'deal_price', 'image_url', 'hold_minutes', 'created_by'];

function dealSummary(deal) {
  return {
    id: deal.id, title: deal.title, status: deal.status, deal_price: deal.deal_price,
    image_url: deal.image_url, hold_minutes: deal.hold_minutes,
  };
}

async function getReservation(user, reservationId) {
  const [reservation] = await Reservation.findAll({
    where: { id: reservationId },
    include: [
      { model: Deal, as: 'deal', attributes: DEAL_ATTRIBUTES },
      { model: ReservationEvent, as: 'events' },
      { model: Payment, as: 'payments', attributes: ['id', 'status', 'amount', 'card_last4', 'failure_reason', 'created_at', 'resolved_at'] },
      { model: User, as: 'user', attributes: ['id', 'name', 'email'] },
    ],
    order: [[{ model: ReservationEvent, as: 'events' }, 'id', 'ASC'], [{ model: Payment, as: 'payments' }, 'id', 'ASC']],
  });
  if (!reservation) throw new AppError(404, 'NOT_FOUND', 'Reservation not found');

  assertCan(user, 'reservations:view', {
    id: reservation.id,
    user_id: reservation.user_id,
    status: reservation.status,
    deal_created_by: reservation.deal.created_by,
  });

  const view = {
    ...toReservationView(reservation),
    deal: dealSummary(reservation.deal),
    events: reservation.events.map((e) => ({
      id: e.id, from_status: e.from_status, to_status: e.to_status, reason: e.reason, at: e.at,
    })),
    // Payment attempts (only the last 4 card digits exist anywhere in the system).
    payments: reservation.payments.map((p) => ({
      id: p.id, status: p.status, amount: Number(p.amount).toFixed(2), card_last4: p.card_last4,
      failure_reason: p.failure_reason, created_at: p.created_at, resolved_at: p.resolved_at,
    })),
  };
  if (user.role !== ROLES.CUSTOMER) view.user = reservation.user.get({ plain: true });
  return { reservation: view, server_time: await databaseNow() };
}

async function listReservations(user, { page, page_size, status, deal_id, sort }) {
  const where = {};
  if (status) where.status = status;
  if (deal_id) where.deal_id = deal_id;
  if (user.role === ROLES.CUSTOMER) where.user_id = user.id; // a customer only ever sees their own

  const dealInclude = { model: Deal, as: 'deal', attributes: DEAL_ATTRIBUTES };
  if (user.role === ROLES.DEAL_MANAGER) {
    dealInclude.required = true; // a manager only sees reservations on their own deals
    dealInclude.where = { created_by: user.id };
  }
  const include = [dealInclude];
  if (user.role !== ROLES.CUSTOMER) include.push({ model: User, as: 'user', attributes: ['id', 'name', 'email'] });

  const { rows, count } = await Reservation.findAndCountAll({
    where,
    include,
    order: [['id', sort === 'oldest' ? 'ASC' : 'DESC']],
    limit: page_size,
    offset: (page - 1) * page_size,
  });

  return {
    data: rows.map((row) => {
      const view = { ...toReservationView(row), deal: dealSummary(row.deal) };
      if (user.role !== ROLES.CUSTOMER) view.user = row.user.get({ plain: true });
      return view;
    }),
    page,
    page_size,
    total: count,
    server_time: await databaseNow(),
  };
}

module.exports = {
  reserve, cancelReservation, expireDueHolds, expireOneDueHold, releaseHold,
  getReservation, listReservations, toReservationView,
};
