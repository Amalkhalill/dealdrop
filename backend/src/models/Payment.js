'use strict';

const { PAYMENT_STATUS } = require('../domain/constants');

// Only the last 4 digits of a card are stored. The full number never enters this system.
module.exports = (sequelize, DataTypes) => sequelize.define('Payment', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  reservation_id: { type: DataTypes.INTEGER, allowNull: false },
  charge_key: { type: DataTypes.STRING(200), allowNull: false },
  amount: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  card_last4: { type: DataTypes.CHAR(4), allowNull: false },
  status: {
    type: DataTypes.STRING(12),
    allowNull: false,
    defaultValue: PAYMENT_STATUS.PENDING,
    validate: { isIn: [Object.values(PAYMENT_STATUS)] },
  },
  failure_reason: { type: DataTypes.TEXT, allowNull: true },
  poll_attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  resolved_at: { type: DataTypes.DATE, allowNull: true },
  next_check_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  check_failures: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  last_checked_at: { type: DataTypes.DATE, allowNull: true },
}, {
  tableName: 'payments',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: false,
});
