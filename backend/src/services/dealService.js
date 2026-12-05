'use strict';

const { Op, QueryTypes } = require('sequelize');
const AppError = require('../errors/AppError');
const logger = require('../config/logger');
const { sequelize, Deal } = require('../models');
const { assertCan } = require('../policies');
const { DEAL_STATUS, ROLES } = require('../domain/constants');
const { assertTransition } = require('../domain/dealStateMachine');

// Customers only see what they need to browse and reserve. Staff see everything.
const CUSTOMER_FIELDS = [
  'id', 'title', 'description', 'image_url', 'original_price', 'deal_price', 'total_stock',
  'available_stock', 'go_live_at', 'ends_at', 'per_customer_limit', 'hold_minutes', 'status',
];

function toDealView(user, deal) {
  const plain = deal.get({ plain: true });
  if (user.role !== ROLES.CUSTOMER) return plain;
  return Object.fromEntries(CUSTOMER_FIELDS.map((key) => [key, plain[key]]));
}

async function databaseNow() {
  const [row] = await sequelize.query('SELECT now() AS now', { type: QueryTypes.SELECT });
  return row.now; // the browser uses this to correct its own clock for countdowns
}

// Rules that compare fields with each other. The database has the same rules as CHECK
// constraints; checking here first gives the user a clear message instead of a database error.
function assertDealRules(deal) {
  const issues = [];
  if (Number(deal.deal_price) > Number(deal.original_price)) {
    issues.push({ path: 'deal_price', message: 'Deal price cannot be higher than the original price' });
  }
  if (new Date(deal.go_live_at) >= new Date(deal.ends_at)) {
    issues.push({ path: 'ends_at', message: 'End time must be after the go-live time' });
  }
  if (Number(deal.per_customer_limit) > Number(deal.total_stock)) {
    issues.push({ path: 'per_customer_limit', message: 'Per-customer limit cannot be higher than the total stock' });
  }
  if (issues.length > 0) throw new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', issues);
}

// Safety net: if some rule slips past the checks above, the database CHECK constraint fires
// (error code 23514). Turn it into a clean 400 instead of a 500.
function mapDbError(err) {
  if (err && err.parent && err.parent.code === '23514') {
    return new AppError(400, 'VALIDATION_ERROR', 'The deal values break a database rule', [
      { path: '', message: err.parent.constraint || 'check constraint failed' },
    ]);
  }
  return err;
}

// SELECT ... FOR UPDATE: takes the row lock. Anyone else who wants to change this deal at the
// same moment (another staff member, the worker) waits until our transaction finishes.
// We decide only AFTER the lock is held, so we always judge the deal's latest state.
async function loadForUpdate(id, transaction) {
  const deal = await Deal.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!deal) throw new AppError(404, 'NOT_FOUND', 'Deal not found');
  return deal;
}

async function createDeal(user, input) {
  assertCan(user, 'deals:create');
  assertDealRules(input);
  try {
    const deal = await Deal.create({
      created_by: user.id,
      title: input.title,
      description: input.description,
      image_url: input.image_url === undefined ? null : input.image_url,
      original_price: input.original_price,
      deal_price: input.deal_price,
      starting_stock: input.total_stock,
      total_stock: input.total_stock,
      available_stock: input.total_stock,
      held_stock: 0,
      sold_stock: 0,
      go_live_at: input.go_live_at,
      ends_at: input.ends_at,
      per_customer_limit: input.per_customer_limit,
      hold_minutes: input.hold_minutes,
      status: DEAL_STATUS.DRAFT,
    });
    logger.info({ dealId: deal.id, actor: user.id }, 'deal created');
    return toDealView(user, deal);
  } catch (err) {
    throw mapDbError(err);
  }
}

// Edit rules (approved): only while DRAFT or SCHEDULED, by Admin (any deal) or the owning Deal
// Manager. Once a deal is LIVE, SOLD_OUT or ENDED NOBODY can edit it, not even an Admin.
// The stock fields move together: there are no reservations yet, so starting, total and
// available stock are all set to the new total_stock.
async function updateDeal(user, id, changes) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const deal = await loadForUpdate(id, transaction);
      assertCan(user, 'deals:edit', deal); // role -> visibility -> ownership -> state

      const values = { ...changes };
      if (changes.total_stock !== undefined) {
        values.starting_stock = changes.total_stock;
        values.available_stock = changes.total_stock;
      }
      assertDealRules({ ...deal.get({ plain: true }), ...values });

      await deal.update(values, { transaction });
      logger.info({ dealId: id, actor: user.id, fields: Object.keys(changes) }, 'deal edited');
      return toDealView(user, deal);
    });
  } catch (err) {
    throw mapDbError(err);
  }
}

// One function for schedule / unschedule / end. Same recipe each time:
// lock the row -> may this user do it (policy) -> is the move legal (state machine) -> save.
async function transition(user, id, action, to, extraCheck) {
  try {
    return await sequelize.transaction(async (transaction) => {
      const deal = await loadForUpdate(id, transaction);
      assertCan(user, `deals:${action}`, deal);
      const from = deal.status;
      assertTransition(from, to);
      if (extraCheck) await extraCheck(deal, transaction);
      await deal.update({ status: to }, { transaction });
      logger.info({ dealId: id, from, to, actor: user.id }, 'deal transition');
      return toDealView(user, deal);
    });
  } catch (err) {
    throw mapDbError(err);
  }
}

// A deal whose end time has already passed can never run, so it cannot be scheduled.
async function assertNotAlreadyOver(deal, transaction) {
  const [row] = await sequelize.query(
    'SELECT (ends_at > clock_timestamp()) AS in_future FROM deals WHERE id = :id',
    { transaction, replacements: { id: deal.id }, type: QueryTypes.SELECT },
  );
  if (!row.in_future) {
    throw new AppError(400, 'INVALID_SCHEDULE', 'The end time has already passed. Edit the deal before scheduling it.');
  }
}

const scheduleDeal = (user, id) => transition(user, id, 'schedule', DEAL_STATUS.SCHEDULED, assertNotAlreadyOver);
const unscheduleDeal = (user, id) => transition(user, id, 'unschedule', DEAL_STATUS.DRAFT);
const endDeal = (user, id) => transition(user, id, 'end', DEAL_STATUS.ENDED);

async function getDeal(user, id) {
  const deal = await Deal.findByPk(id);
  if (!deal) throw new AppError(404, 'NOT_FOUND', 'Deal not found');
  assertCan(user, 'deals:view', deal); // other people's drafts look like they do not exist (404)
  return { deal: toDealView(user, deal), server_time: await databaseNow() };
}

const SORTS = {
  go_live_desc: [['go_live_at', 'DESC'], ['id', 'DESC']],
  go_live_asc: [['go_live_at', 'ASC'], ['id', 'ASC']],
  newest: [['created_at', 'DESC'], ['id', 'DESC']],
};

async function listDeals(user, { page, page_size, status, q, mine, sort }) {
  const and = [];
  // Visibility: customers never see drafts; managers see only their OWN drafts; admins see all.
  if (user.role === ROLES.CUSTOMER) {
    and.push({ status: { [Op.ne]: DEAL_STATUS.DRAFT } });
  } else if (user.role === ROLES.DEAL_MANAGER) {
    and.push({ [Op.or]: [{ status: { [Op.ne]: DEAL_STATUS.DRAFT } }, { created_by: user.id }] });
  }
  if (status) and.push({ status });
  if (mine) and.push({ created_by: user.id });
  if (q) and.push({ title: { [Op.iLike]: `%${q.replace(/[\\%_]/g, '\\$&')}%` } });

  const { rows, count } = await Deal.findAndCountAll({
    where: and.length > 0 ? { [Op.and]: and } : {},
    order: SORTS[sort],
    limit: page_size,
    offset: (page - 1) * page_size,
  });
  return {
    data: rows.map((deal) => toDealView(user, deal)),
    page,
    page_size,
    total: count,
    server_time: await databaseNow(),
  };
}

module.exports = {
  createDeal, updateDeal, scheduleDeal, unscheduleDeal, endDeal, getDeal, listDeals, toDealView,
};