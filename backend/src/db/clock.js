'use strict';

const { QueryTypes } = require('sequelize');
const { sequelize } = require('./sequelize');

// The DATABASE's clock. Deadlines (hold expiry, deal times) are always judged by this clock,
// never by the browser's or the app's.
async function databaseNow() {
  const [row] = await sequelize.query('SELECT clock_timestamp() AS now', { type: QueryTypes.SELECT });
  return row.now;
}

module.exports = { databaseNow };