'use strict';

const { Sequelize } = require('sequelize');
const env = require('../config/env');
const logger = require('../config/logger');

// One Sequelize instance (with one connection pool) per process.
// PostgreSQL is the single source of truth for all DealDrop business data.
const sequelize = new Sequelize(env.databaseUrl, {
  dialect: 'postgres',
  logging: (sql) => logger.debug({ sql }, 'sql'),
  pool: { max: env.dbPoolMax, min: 0, acquire: 30000, idle: 10000 },
});

// On "docker compose up" PostgreSQL may need a few seconds. Retry instead of crashing.
async function connectWithRetry({ attempts = 15, delayMs = 2000 } = {}) {
  for (let i = 1; i <= attempts; i += 1) {
    try {
      await sequelize.authenticate();
      logger.info('PostgreSQL connection established');
      return;
    } catch (err) {
      logger.warn({ attempt: i, attempts, err: err.message }, 'PostgreSQL not ready, retrying');
      if (i === attempts) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

module.exports = { sequelize, connectWithRetry };