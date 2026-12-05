'use strict';

const ledgerService = require('../services/ledgerService');

async function ledger(req, res) {
  res.json(await ledgerService.listLedger(req.user, req.valid.params.id, req.valid.query));
}

async function reconciliation(req, res) {
  res.json(await ledgerService.reconciliationReport(req.user, req.valid.query));
}

module.exports = { ledger, reconciliation };