'use strict';

// The one hub of this process, wired to PostgreSQL and the session check.

const env = require('../config/env');
const logger = require('../config/logger');
const { createHub } = require('./hub');
const { connectListener } = require('./pgListener');
const authService = require('../services/authService');

const hub = createHub({
  connect: (handlers) => connectListener({ databaseUrl: env.databaseUrl, ...handlers }),
  validateSession: authService.findSessionUser,
  heartbeatMs: env.sseHeartbeatMs,
  coalesceMs: env.sseCoalesceMs,
  maxPerUser: env.sseMaxPerUser,
  log: logger,
});

module.exports = hub;
