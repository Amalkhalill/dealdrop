'use strict';

const AppError = require('../errors/AppError');

// Reserve and pay REQUIRE an Idempotency-Key header (design). The client creates one random
// key (for example a UUID) per user action and re-sends the SAME key when it retries.
function requireIdempotencyKey(req, res, next) {
  const raw = req.get('Idempotency-Key');
  if (raw === undefined || raw.trim() === '') {
    throw new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'The Idempotency-Key header is required');
  }
  const key = raw.trim();
  if (!/^[\x21-\x7E]{1,200}$/.test(key)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Idempotency-Key must be 1 to 200 visible characters without spaces');
  }
  req.idempotencyKey = key;
  next();
}

module.exports = { requireIdempotencyKey };