'use strict';

const config = require('./config');
const logger = require('./logger');
const { openDb } = require('./db');
const { createApp } = require('./app');

const db = openDb(config.dbPath);
const app = createApp({ db, config, logger });

const server = app.listen(config.port, () => {
  logger.info({
    port: config.port,
    randomMode: config.randomMode,
    responseDelayMs: config.responseDelayMs,
    noResponseMs: config.noResponseMs,
  }, 'Payment mock listening');
});

function shutdown(signal) {
  logger.info({ signal }, 'Shutting down payment mock');
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
