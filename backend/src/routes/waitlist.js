'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { requireIdempotencyKey } = require('../middleware/idempotencyKey');
const { dealIdParam } = require('../validation/schemas');
const { reservationIdParam } = require('../validation/reservationSchemas');
const controller = require('../controllers/waitlistController');

const router = express.Router();
const params = validate({ params: dealIdParam });

// Who may do what (customer vs staff, own deal, deal state) is decided by the policy layer
// and the service, on the locked rows. Join and leave need an Idempotency-Key like reserve does.
router.get('/deals/:id/waitlist', authenticate, params, controller.get);
router.post('/deals/:id/waitlist', authenticate, requireIdempotencyKey, params, controller.join);
router.delete('/deals/:id/waitlist', authenticate, requireIdempotencyKey, params, controller.leave);


// Waitlist offers: a released unit held for the first customer in line (status OFFERED).
const offerParams = validate({ params: reservationIdParam });
router.post('/reservations/:id/accept-offer', authenticate, requireIdempotencyKey, offerParams, controller.acceptOffer);
router.post('/reservations/:id/decline-offer', authenticate, requireIdempotencyKey, offerParams, controller.declineOffer);

module.exports = router;
