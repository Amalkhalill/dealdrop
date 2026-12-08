'use strict';

const { QueryTypes } = require('sequelize');
const AppError = require('../errors/AppError');
const { sequelize, Deal } = require('../models');
const { assertCan } = require('../policies');
const { ROLES } = require('../domain/constants');
const { ANALYTICS_SQL } = require('../../sql/analytics.sql');
const { buildDealAnalytics, summarize, BASIS } = require('../domain/analytics');
const { databaseNow } = require('../db/clock');

async function load({ dealId = null, managerId = null, from = null, to = null, listMode }) {
  const rows = await sequelize.query(ANALYTICS_SQL, {
    bind: [dealId, managerId, from, to, listMode],
    type: QueryTypes.SELECT,
  });
  return rows.map(buildDealAnalytics);
}

// GET /analytics/deals. Admin: every deal. Deal Manager: only their own deals (the SQL filter, not the UI).
async function listAnalytics(user, { from, to, page, page_size }) {
  assertCan(user, 'reports:view');
  const managerId = user.role === ROLES.DEAL_MANAGER ? user.id : null;
  const all = await load({ managerId, from: from || null, to: to || null, listMode: true });
  return {
    range: { from: from || null, to: to || null },
    basis: BASIS,
    summary: summarize(all),
    data: all.slice((page - 1) * page_size, page * page_size),
    page,
    page_size,
    total: all.length,
    server_time: await databaseNow(),
  };
}

// GET /deals/:id/analytics. Same visibility rule as the ledger: Admin any deal, Deal Manager their own.
async function dealAnalytics(user, dealId, { from, to }) {
  const deal = await Deal.findByPk(dealId);
  if (!deal) throw new AppError(404, 'NOT_FOUND', 'Deal not found');
  assertCan(user, 'deals:analytics', deal);
  const [analytics] = await load({ dealId, from: from || null, to: to || null, listMode: false });
  return {
    range: { from: from || null, to: to || null },
    basis: BASIS,
    analytics,
    server_time: await databaseNow(),
  };
}

module.exports = { listAnalytics, dealAnalytics };
