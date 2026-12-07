'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireIdempotencyKey } = require('../middleware/idempotencyKey');
const { authorize } = require('../policies');
const schemas = require('../validation/reservationSchemas');
const { dealIdParam } = require('../validation/schemas');
const controller = require('../controllers/reservationController');
const paymentController = require('../controllers/paymentController');

const router = express.Router();

// Reserve: customers only (policy), Idempotency-Key required, quantity validated.
router.post(
  '/deals/:id/reservations',
  authenticate,
  requireIdempotencyKey,
  validate({ params: dealIdParam, body: schemas.reserveBody }),
  controller.reserve,
);

router.get('/reservations', authenticate, authorize('reservations:list'), validate({ query: schemas.listReservations }), controller.list);
router.get('/reservations/:id', authenticate, validate({ params: schemas.reservationIdParam }), controller.get);
// Pay: customers only (policy, inside the service), Idempotency-Key required.
router.post(
  '/reservations/:id/pay',
  authenticate,
  requireIdempotencyKey,
  validate({ params: schemas.reservationIdParam, body: schemas.payBody }),
  paymentController.pay,
);
router.post('/reservations/:id/cancel', authenticate, validate({ params: schemas.reservationIdParam }), controller.cancel);

module.exports = router;
