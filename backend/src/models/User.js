'use strict';

const { ROLES } = require('../domain/constants');

module.exports = (sequelize, DataTypes) => sequelize.define('User', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  name: { type: DataTypes.STRING(120), allowNull: false },
  email: { type: DataTypes.STRING(255), allowNull: false },
  password_hash: { type: DataTypes.STRING(100), allowNull: false },
  role: { type: DataTypes.STRING(20), allowNull: false, validate: { isIn: [Object.values(ROLES)] } },
  is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
}, {
  tableName: 'users',
  timestamps: true,
  createdAt: 'created_at',
  updatedAt: 'updated_at',
  // The password hash is hidden by default. Login code must use User.unscoped().
  defaultScope: { attributes: { exclude: ['password_hash'] } },
});