'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const schemas = require('../validation/schemas');
const controller = require('../controllers/authController');

const router = express.Router();

router.post('/auth/register', validate({ body: schemas.register }), controller.register);
router.post('/auth/login', validate({ body: schemas.login }), controller.login);
router.post('/auth/logout', authenticate, controller.logout);
router.get('/auth/me', authenticate, controller.me);

module.exports = router;