'use strict';

const { QueryTypes } = require('sequelize');
const AppError = require('../errors/AppError');
const { sequelize, Deal, LedgerEntry, User } = require('../models');
const { assertCan } = require('../policies');
const { ROLES } = require('../domain/constants');
const { reconcileDeal } = require('../domain/reconciliation');
const { databaseNow } = require('../db/clock');

// ONE statement = ONE consistent snapshot: the counters, the ledger sums and the reservation
// sums are all read at the same instant, even while customers keep reserving.
// $1 = a single deal id (or NULL for all), $2 = a manager id (or NULL for everyone's deals).
const RECONCILIATION_SQL = `
  WITH scope AS (
    SELECT * FROM deals d
     WHERE ($1::int IS NULL OR d.id = $1::int)
       AND ($2::int IS NULL OR d.created_by = $2::int)
  ),
  led AS (
    SELECT deal_id,
           SUM(delta_available) AS available, SUM(delta_held) AS held, SUM(delta_sold) AS sold
      FROM ledger_entries WHERE deal_id IN (SELECT id FROM scope) GROUP BY deal_id
  ),
  res AS (
    SELECT deal_id,
           COALESCE(SUM(quantity) FILTER (WHERE status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'OFFERED')), 0) AS held,
           COALESCE(SUM(quantity) FILTER (WHERE status = 'CONFIRMED'), 0) AS sold
      FROM reservations WHERE deal_id IN (SELECT id FROM scope) GROUP BY deal_id
  )
  SELECT s.id, s.title, s.status, s.starting_stock, s.total_stock,
         s.available_stock, s.held_stock, s.sold_stock,
         s.starting_stock + COALESCE(l.available, 0) AS ledger_available,
         COALESCE(l.held, 0) AS ledger_held,
         COALESCE(l.sold, 0) AS ledger_sold,
         COALESCE(r.held, 0) AS reservations_held,
         COALESCE(r.sold, 0) AS reservations_sold
    FROM scope s
    LEFT JOIN led l ON l.deal_id = s.id
    LEFT JOIN res r ON r.deal_id = s.id
   ORDER BY s.id DESC`;

async function reconcile({ dealId = null, managerId = null } = {}) {
  const rows = await sequelize.query(RECONCILIATION_SQL, { bind: [dealId, managerId], type: QueryTypes.SELECT });
  return rows.map(reconcileDeal);
}

// GET /reports/reconciliation. Admin: every deal. Deal Manager: only their own deals.
async function reconciliationReport(user, { deal_id, page, page_size }) {
  assertCan(user, 'reports:view');
  const managerId = user.role === ROLES.DEAL_MANAGER ? user.id : null;
  const results = await reconcile({ dealId: deal_id || null, managerId });

  // Problems first, then newest deals first.
  const ordered = [...results.filter((r) => !r.balanced), ...results.filter((r) => r.balanced)];
  const unbalanced = results.length - results.filter((r) => r.balanced).length;
  return {
    balanced: unbalanced === 0,
    total_deals: results.length,
    unbalanced_count: unbalanced,
    page,
    page_size,
    data: ordered.slice((page - 1) * page_size, page * page_size),
    checked_at: await databaseNow(),
  };
}

// GET /deals/:id/ledger
async function listLedger(user, dealId, { page, page_size, entry_type }) {
  const deal = await Deal.findByPk(dealId);
  if (!deal) throw new AppError(404, 'NOT_FOUND', 'Deal not found');
  assertCan(user, 'deals:ledger', deal); // admin: any deal; manager: own deals; customer: never

  const where = { deal_id: dealId };
  if (entry_type) where.entry_type = entry_type;
  const { rows, count } = await LedgerEntry.findAndCountAll({
    where,
    include: [{ model: User, as: 'actor', attributes: ['id', 'name', 'email'], required: false }],
    order: [['id', 'DESC']],
    limit: page_size,
    offset: (page - 1) * page_size,
  });
  const [reconciliation] = await reconcile({ dealId });
  return {
    data: rows.map((row) => row.get({ plain: true })),
    page,
    page_size,
    total: count,
    reconciliation,
    server_time: await databaseNow(),
  };
}

module.exports = { reconcile, reconciliationReport, listLedger };
