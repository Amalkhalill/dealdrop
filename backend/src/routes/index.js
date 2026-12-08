'use strict';

const express = require('express');

const router = express.Router();
router.use(require('./auth'));
router.use(require('./users'));
router.use(require('./deals'));
router.use(require('./reservations'));
router.use(require('./waitlist'));
router.use(require('./notifications'));
router.use(require('./events'));
router.use(require('./ledger'));
router.use(require('./analytics'));

module.exports = router;
