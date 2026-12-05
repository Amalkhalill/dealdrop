'use strict';

const env = require('./config/env');
const logger = require('./config/logger');
const { sequelize, connectWithRetry } = require('./db/sequelize');
const { createApp, healthRedis } = require('./app');
const { closeRateLimiter } = require('./services/rateLimiter');

async function main() {
  await connectWithRetry();
  const app = createApp();
  const server = app.listen(env.apiPort, () => {
    logger.info({ port: env.apiPort }, 'DealDrop API listening');
  });

  // Graceful shutdown: stop taking requests, finish running ones, close connections.
  async function shutdown(signal) {
    logger.info({ signal }, 'Shutting down API');
    server.close(async () => {
      await sequelize.close();
      healthRedis.disconnect();
      await closeRateLimiter();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'API failed to start');
  process.exit(1);
});