'use strict';

// PostgreSQL sometimes cancels ONE of two transactions that block each other (deadlock) or
// cannot be ordered (serialization failure). Nothing is wrong: the cancelled transaction
// simply has to be run again. The design allows at most 3 attempts, with a small random
// pause ("jitter") so the two competitors do not collide again at the same instant.
const RETRYABLE_CODES = new Set(['40P01', '40001']); // deadlock_detected, serialization_failure

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isRetryable(err) {
  const code = err && ((err.parent && err.parent.code) || err.code);
  return RETRYABLE_CODES.has(code);
}

async function withRetry(fn, { attempts = 3, baseDelayMs = 20 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (!isRetryable(err) || attempt >= attempts) throw err;
      await sleep(baseDelayMs * attempt + Math.random() * baseDelayMs * attempt);
    }
  }
}

module.exports = { withRetry, isRetryable, RETRYABLE_CODES };