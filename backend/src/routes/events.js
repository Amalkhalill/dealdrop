'use strict';

const express = require('express');
const { authenticate } = require('../middleware/authenticate');
const controller = require('../controllers/eventsController');

const router = express.Router();

// Real-time stream for the logged-in user (deal stock/status for everyone, private events for you).
router.get('/events', authenticate, controller.stream);

module.exports = router;
