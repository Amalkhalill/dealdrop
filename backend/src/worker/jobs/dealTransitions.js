'use strict';

const { QueryTypes } = require('sequelize');
const logger = require('../../config/logger');
const { sequelize } = require('../../db/sequelize');
const waitlist = require('../../../sql/waitlist.sql');

// Runs every second. It is a SWEEP over database state, not a timer per deal, so work missed
// while the worker was down is picked up on the first run after it restarts.
//
// Each step is ONE atomic UPDATE. The WHERE clause re-checks the status and the time at the
// moment the row is locked, so this can never conflict with a staff action (edit, unschedule,
// end) happening at the same moment: PostgreSQL makes one of them wait for the other.
//
// Order matters: a SCHEDULED deal whose whole window is already over (worker was down) first
// passes through LIVE and is ended right after, in the same run. No reservation can happen in
// between because reserving also requires ends_at > now. This keeps to the designed transitions.
async function runDealTransitions() {
  const wentLive = await sequelize.query(
    `UPDATE deals
        SET status = 'LIVE', updated_at = now()
      WHERE status = 'SCHEDULED' AND go_live_at <= clock_timestamp()
      RETURNING id`,
    { type: QueryTypes.SELECT },
  );

  const ended = await sequelize.query(
    `UPDATE deals
        SET status = 'ENDED', updated_at = now()
      WHERE status IN ('LIVE', 'SOLD_OUT') AND ends_at <= clock_timestamp()
      RETURNING id`,
    { type: QueryTypes.SELECT },
  );

  // Nobody keeps waiting for a deal that has ended (staff ended it, or its end time passed).
  // Customers who already hold an OFFER keep it until it runs out; it cannot be accepted any more
  // (the deal is over) and its unit is simply released.
  const closedWaiting = await waitlist.closeWaitingOfEndedDeals();
  if (closedWaiting.length > 0) logger.info({ entryIds: closedWaiting.map((r) => r.id) }, 'waitlist entries closed: deal ended');

  if (wentLive.length > 0) logger.info({ dealIds: wentLive.map((r) => r.id) }, 'deals went live');
  if (ended.length > 0) logger.info({ dealIds: ended.map((r) => r.id) }, 'deals ended');

  return { wentLive: wentLive.map((r) => r.id), ended: ended.map((r) => r.id) };
}

module.exports = { runDealTransitions };
