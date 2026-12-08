'use strict';

const express = require('express');
const { z } = require('zod');
const { validate } = require('../middleware/validate');
const { authenticate } = require('../middleware/authenticate');
const controller = require('../controllers/notificationController');

const MAX_INT = 2147483647;
const router = express.Router();

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  unread: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  before_id: z.coerce.number().int().positive().max(MAX_INT).optional(),
});
const idParam = z.object({ id: z.coerce.number().int().positive().max(MAX_INT) });

// Everything is scoped to the logged-in user in SQL (WHERE user_id = ...). Marking as read is
// naturally idempotent (read twice = same result), so no Idempotency-Key is needed.
router.get('/notifications', authenticate, validate({ query: listQuery }), controller.list);
router.post('/notifications/read-all', authenticate, controller.markAllRead);
router.post('/notifications/:id/read', authenticate, validate({ params: idParam }), controller.markRead);

module.exports = router;
