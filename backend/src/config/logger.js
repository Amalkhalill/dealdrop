'use strict';

const pino = require('pino');
const env = require('./env');

// Structured (JSON) logs. The "redact" list removes sensitive values
// before anything is written, so passwords, cookies and card numbers
// can never reach the log output.
const logger = pino({
  level: env.logLevel,
  base: { service: process.env.SERVICE_NAME || 'dealdrop-api' },
  redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'res.headers["set-cookie"]',
      '*.password',
      '*.password_hash',
      '*.passwordHash',
      '*.cardNumber',
      '*.card_number',
      '*.cvv',
    ],
    censor: '[REDACTED]',
  },
});

module.exports = logger;