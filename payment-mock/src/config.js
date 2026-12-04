'use strict';

function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) throw new Error(`Environment variable ${name} must be an integer`);
  return n;
}

module.exports = Object.freeze({
  port: int('PAYMENT_MOCK_PORT', 5000),
  dbPath: process.env.PAYMENT_MOCK_DB_PATH || './data/payments.sqlite',
  logLevel: process.env.LOG_LEVEL || 'info',
});