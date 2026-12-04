'use strict';

const IORedis = require('ioredis');
const env = require('../config/env');
const logger = require('../config/logger');

// Factory: BullMQ needs its own connections, and a BullMQ *worker* requires
// maxRetriesPerRequest = null. Redis holds only job schedules and login
// rate-limit counters, never business data.
function createRedis(options = {}) {
  const client = new IORedis(env.redisUrl, { maxRetriesPerRequest: null, ...options });
  client.on('error', (err) => logger.error({ err: err.message }, 'Redis error'));
  return client;
}

module.exports = { createRedis };