'use strict';

// Used ONLY by sequelize-cli (migrations and seeders).
// The running app uses src/db/sequelize.js instead.
// seederStorage "sequelize" remembers which seeders already ran, so
// restarting the API never inserts the demo data twice.
const base = {
  use_env_variable: 'DATABASE_URL',
  dialect: 'postgres',
  seederStorage: 'sequelize',
  logging: false,
};

module.exports = { development: base, test: base, production: base };