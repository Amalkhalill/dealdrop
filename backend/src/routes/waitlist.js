'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireIdempotencyKey } = require('../middleware/idempotencyKey');
const { dealIdParam } = require('../validation/schemas');
const controller = require('../controllers/waitlistController');

const router = express.Router();
const params = validate({ params: dealIdParam });

// Who may do what (customer vs staff, own deal, deal state) is decided by the policy layer
// and the service, on the locked rows. Join and leave need an Idempotency-Key like reserve does.
router.get('/deals/:id/waitlist', authenticate, params, controller.get);
router.post('/deals/:id/waitlist', authenticate, requireIdempotencyKey, params, controller.join);
router.delete('/deals/:id/waitlist', authenticate, requireIdempotencyKey, params, controller.leave);

module.exports = router;
