'use strict';

const pino = require('pino');
const config = require('./config');

// Card numbers must never be logged. These paths are removed before output.
module.exports = pino({
  level: config.logLevel,
  base: { service: 'payment-mock' },
  redact: { paths: ['*.cardNumber', '*.card_number', 'req.body.cardNumber', '*.cvv'], censor: '[REDACTED]' },
});