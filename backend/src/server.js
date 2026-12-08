'use strict';

const env = require('./config/env');
const logger = require('./config/logger');
const { sequelize, connectWithRetry } = require('./db/sequelize');
const { createApp, healthRedis } = require('./app');
const { closeRateLimiter } = require('./services/rateLimiter');
const hub = require('./realtime');

async function main() {
  await connectWithRetry();
  const app = createApp();
  const server = app.listen(env.apiPort, () => {
    logger.info({ port: env.apiPort }, 'DealDrop API listening');
  });
  await hub.start(); // real-time stream: LISTEN to PostgreSQL announcements

  // Graceful shutdown: stop taking requests, finish running ones, close connections.
  async function shutdown(signal) {
    logger.info({ signal }, 'Shutting down API');
    await hub.stop(); // open SSE streams would keep server.close() waiting forever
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
