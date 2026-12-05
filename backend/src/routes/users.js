'use strict';

const express = require('express');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const { authorize } = require('../policies');
const schemas = require('../validation/schemas');
const controller = require('../controllers/userController');

const router = express.Router();

// Everything under /users: must be logged in AND pass the 'users:manage' policy (admin only).
router.use('/users', authenticate, authorize('users:manage'));

router.post('/users', validate({ body: schemas.createStaff }), controller.create);
router.get('/users', validate({ query: schemas.listUsers }), controller.list);
router.patch('/users/:id', validate({ params: schemas.userIdParam, body: schemas.updateUser }), controller.update);

module.exports = router;