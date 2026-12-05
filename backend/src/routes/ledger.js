'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const schemas = require('../validation/reservationSchemas');
const { dealIdParam } = require('../validation/schemas');
const controller = require('../controllers/ledgerController');

const router = express.Router();

router.get(
  '/deals/:id/ledger',
  authenticate,
  validate({ params: dealIdParam, query: schemas.ledgerQuery }),
  controller.ledger,
);
router.get('/reports/reconciliation', authenticate, validate({ query: schemas.reconciliationQuery }), controller.reconciliation);

module.exports = router;