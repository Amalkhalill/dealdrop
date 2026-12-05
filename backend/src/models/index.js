'use strict';

const { DataTypes } = require('sequelize');
const { sequelize } = require('../db/sequelize');

const User = require('./User')(sequelize, DataTypes);
const Session = require('./Session')(sequelize, DataTypes);
const Deal = require('./Deal')(sequelize, DataTypes);
const Reservation = require('./Reservation')(sequelize, DataTypes);
const ReservationEvent = require('./ReservationEvent')(sequelize, DataTypes);
const Payment = require('./Payment')(sequelize, DataTypes);
const LedgerEntry = require('./LedgerEntry')(sequelize, DataTypes);
const IdempotencyKey = require('./IdempotencyKey')(sequelize, DataTypes);

// ---- Associations (how tables connect). The database foreign keys already exist
// from the migrations; these tell Sequelize how to JOIN them. ----
User.hasMany(Session, { foreignKey: 'user_id', as: 'sessions' });
Session.belongsTo(User, { foreignKey: 'user_id', as: 'user' });

User.hasMany(Deal, { foreignKey: 'created_by', as: 'deals' });
Deal.belongsTo(User, { foreignKey: 'created_by', as: 'creator' });

Deal.hasMany(Reservation, { foreignKey: 'deal_id', as: 'reservations' });
Reservation.belongsTo(Deal, { foreignKey: 'deal_id', as: 'deal' });

User.hasMany(Reservation, { foreignKey: 'user_id', as: 'reservations' });
Reservation.belongsTo(User, { foreignKey: 'user_id', as: 'user' });

Reservation.hasMany(ReservationEvent, { foreignKey: 'reservation_id', as: 'events' });
ReservationEvent.belongsTo(Reservation, { foreignKey: 'reservation_id', as: 'reservation' });

Reservation.hasMany(Payment, { foreignKey: 'reservation_id', as: 'payments' });
Payment.belongsTo(Reservation, { foreignKey: 'reservation_id', as: 'reservation' });

Deal.hasMany(LedgerEntry, { foreignKey: 'deal_id', as: 'ledger_entries' });
LedgerEntry.belongsTo(Deal, { foreignKey: 'deal_id', as: 'deal' });

Reservation.hasMany(LedgerEntry, { foreignKey: 'reservation_id', as: 'ledger_entries' });
LedgerEntry.belongsTo(Reservation, { foreignKey: 'reservation_id', as: 'reservation' });

User.hasMany(LedgerEntry, { foreignKey: 'actor_id', as: 'ledger_actions' });
LedgerEntry.belongsTo(User, { foreignKey: 'actor_id', as: 'actor' });

User.hasMany(IdempotencyKey, { foreignKey: 'user_id', as: 'idempotency_keys' });
IdempotencyKey.belongsTo(User, { foreignKey: 'user_id', as: 'user' });

module.exports = {
  sequelize,
  User,
  Session,
  Deal,
  Reservation,
  ReservationEvent,
  Payment,
  LedgerEntry,
  IdempotencyKey,
};