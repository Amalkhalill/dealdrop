'use strict';

const { RESERVATION_STATUS } = require('../domain/constants');

module.exports = (sequelize, DataTypes) => sequelize.define('Reservation', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  deal_id: { type: DataTypes.INTEGER, allowNull: false },
  user_id: { type: DataTypes.INTEGER, allowNull: false },
  quantity: { type: DataTypes.INTEGER, allowNull: false, validate: { min: 1 } },
  status: {
    type: DataTypes.STRING(20),
    allowNull: false,
    defaultValue: RESERVATION_STATUS.ACTIVE_HOLD,
    validate: { isIn: [Object.values(RESERVATION_STATUS)] },
  },
  expires_at: { type: DataTypes.DATE, allowNull: false },
}, {
  tableName: 'reservations',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: false,
});