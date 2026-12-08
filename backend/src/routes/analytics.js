'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const schemas = require('../validation/analyticsSchemas');
const { dealIdParam } = require('../validation/schemas');
const controller = require('../controllers/analyticsController');

const router = express.Router();

router.get('/analytics/deals', authenticate, validate({ query: schemas.analyticsListQuery }), controller.list);
router.get('/deals/:id/analytics', authenticate, validate({ params: dealIdParam, query: schemas.dealAnalyticsQuery }), controller.one);

module.exports = router;
