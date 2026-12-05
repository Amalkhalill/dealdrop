'use strict';

const { LEDGER_TYPE, ACTOR_TYPE } = require('../domain/constants');

// Append-only: a database trigger rejects UPDATE and DELETE. Only create() is ever used.
module.exports = (sequelize, DataTypes) => sequelize.define('LedgerEntry', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  deal_id: { type: DataTypes.INTEGER, allowNull: false },
  reservation_id: { type: DataTypes.INTEGER, allowNull: true },
  entry_type: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [Object.values(LEDGER_TYPE)] } },
  delta_available: { type: DataTypes.INTEGER, allowNull: false },
  delta_held: { type: DataTypes.INTEGER, allowNull: false },
  delta_sold: { type: DataTypes.INTEGER, allowNull: false },
  actor_id: { type: DataTypes.INTEGER, allowNull: true },
  actor_type: { type: DataTypes.STRING(10), allowNull: false, validate: { isIn: [Object.values(ACTOR_TYPE)] } },
  reason: { type: DataTypes.TEXT, allowNull: false },
}, {
  tableName: 'ledger_entries',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: false,
});