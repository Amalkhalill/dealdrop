'use strict';

const { expireDueHolds } = require('../../services/reservationService');

// Runs every 5 seconds. A sweep over database state: any ACTIVE_HOLD whose time is up is
// expired and its units go back to stock. Work missed while the worker was down is done on the
// first run after it restarts.
async function runHoldExpiry() {
  return expireDueHolds();
}

module.exports = { runHoldExpiry };