'use strict';

const express = require('express');

const router = express.Router();
router.use(require('./auth'));
router.use(require('./users'));
router.use(require('./deals'));

module.exports = router;