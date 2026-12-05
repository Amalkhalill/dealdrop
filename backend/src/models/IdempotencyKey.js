'use strict';

const { IDEMPOTENCY_STATUS } = require('../domain/constants');

module.exports = (sequelize, DataTypes) => sequelize.define('IdempotencyKey', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  user_id: { type: DataTypes.INTEGER, allowNull: false },
  endpoint: { type: DataTypes.STRING(100), allowNull: false },
  key: { type: DataTypes.STRING(200), allowNull: false },
  request_hash: { type: DataTypes.CHAR(64), allowNull: false },
  status: {
    type: DataTypes.STRING(12),
    allowNull: false,
    defaultValue: IDEMPOTENCY_STATUS.PROCESSING,
    validate: { isIn: [Object.values(IDEMPOTENCY_STATUS)] },
  },
  response_status: { type: DataTypes.INTEGER, allowNull: true },
  response_body: { type: DataTypes.JSONB, allowNull: true },
}, {
  tableName: 'idempotency_keys',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: false,
});