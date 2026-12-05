'use strict';

module.exports = (sequelize, DataTypes) => sequelize.define('ReservationEvent', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  reservation_id: { type: DataTypes.INTEGER, allowNull: false },
  from_status: { type: DataTypes.STRING(20), allowNull: true },
  to_status: { type: DataTypes.STRING(20), allowNull: false },
  reason: { type: DataTypes.TEXT, allowNull: true },
  at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
}, {
  tableName: 'reservation_events',
  timestamps: false,
});