'use strict';

const { createRedis } = require('../db/redis');
const logger = require('../config/logger');
const AppError = require('../errors/AppError');

// Fixed-window counter in Redis (the ONLY thing Redis stores for the API besides BullMQ jobs).
//   INCR key        -> atomically count this attempt
//   EXPIRE key NX   -> start the window only if the key has no timer yet (so a crash can
//                      never leave a counter that lives forever)
let client = null;
function redis() {
  if (!client) client = createRedis({ maxRetriesPerRequest: 1 });
  return client;
}

// Counts one attempt. Throws 429 when the caller went over `max` in the window.
// If Redis is down we FAIL OPEN (let the request through and log an error) so a Redis
// outage cannot lock every customer out of the site. bcrypt is still slow per attempt.
async function hit(scope, id, { max, windowSeconds }) {
  const key = `rl:${scope}:${id}`;
  let count;
  let ttlMs;
  try {
    const results = await redis().multi().incr(key).expire(key, windowSeconds, 'NX').pttl(key).exec();
    const [incrError, incrValue] = results[0];
    if (incrError) throw incrError;
    count = incrValue;
    ttlMs = results[2][1];
  } catch (err) {
    logger.error({ err: err.message, scope }, 'rate limiter unavailable; allowing request (fail open)');
    return;
  }

  if (count > max) {
    const retryAfter = Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : windowSeconds * 1000) / 1000));
    const error = new AppError(429, 'RATE_LIMITED', 'Too many attempts. Please try again later.', {
      retry_after_seconds: retryAfter,
    });
    error.headers = { 'Retry-After': String(retryAfter) };
    throw error;
  }
}

async function reset(scope, id) {
  try {
    await redis().del(`rl:${scope}:${id}`);
  } catch (err) {
    logger.error({ err: err.message, scope }, 'rate limiter reset failed');
  }
}

async function closeRateLimiter() {
  if (client) {
    client.disconnect();
    client = null;
  }
}

module.exports = { hit, reset, closeRateLimiter };