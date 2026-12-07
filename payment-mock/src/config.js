'use strict';

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`Environment variable ${name} must be an integer`);
  return n;
}

function float(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseFloat(raw);
  if (Number.isNaN(n)) throw new Error(`Environment variable ${name} must be a number`);
  return n;
}

function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1';
}

module.exports = Object.freeze({
  port: int('PAYMENT_MOCK_PORT', 5000),
  dbPath: process.env.PAYMENT_MOCK_DB_PATH || './data/payments.sqlite',
  logLevel: process.env.LOG_LEVEL || 'info',
  // Extra delay added to EVERY charge response.
  responseDelayMs: int('MOCK_RESPONSE_DELAY_MS', 0),
  // The test card 4000 0000 0000 0119 stays silent for this long, then the charge is approved.
  noResponseMs: int('MOCK_NO_RESPONSE_MS', 15000),
  // RANDOM mode (for the load script). Needs this switch AND the request header X-Payment-Mode: random.
  randomMode: bool('MOCK_RANDOM_MODE', false),
  randomDeclineRate: float('MOCK_RANDOM_DECLINE_RATE', 0.15),
  randomTimeoutRate: float('MOCK_RANDOM_TIMEOUT_RATE', 0.05),
});
