'use strict';

const { DEAL_STATUS } = require('../domain/constants');

// Note: PostgreSQL returns NUMERIC columns (prices) as strings, e.g. "80.00". That is
// intentional: it avoids floating-point rounding errors with money.
module.exports = (sequelize, DataTypes) => sequelize.define('Deal', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  created_by: { type: DataTypes.INTEGER, allowNull: false },
  title: { type: DataTypes.STRING(200), allowNull: false },
  description: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },
  image_url: { type: DataTypes.TEXT, allowNull: true },
  original_price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  deal_price: { type: DataTypes.DECIMAL(10, 2), allowNull: false },
  starting_stock: { type: DataTypes.INTEGER, allowNull: false },
  total_stock: { type: DataTypes.INTEGER, allowNull: false },
  available_stock: { type: DataTypes.INTEGER, allowNull: false },
  held_stock: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  sold_stock: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  go_live_at: { type: DataTypes.DATE, allowNull: false },
  ends_at: { type: DataTypes.DATE, allowNull: false },
  per_customer_limit: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 2 },
  hold_minutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 10 },
  status: {
    type: DataTypes.STRING(12),
    allowNull: false,
    defaultValue: DEAL_STATUS.DRAFT,
    validate: { isIn: [Object.values(DEAL_STATUS)] },
  },
}, {
  tableName: 'deals',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
});