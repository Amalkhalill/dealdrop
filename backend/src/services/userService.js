'use strict';

const bcrypt = require('bcrypt');
const { Op, QueryTypes, UniqueConstraintError } = require('sequelize');
const env = require('../config/env');
const AppError = require('../errors/AppError');
const { sequelize, User } = require('../models');
const { toPublicUser } = require('./authService');

async function createStaff({ name, email, password, role }) {
  const password_hash = await bcrypt.hash(password, env.bcryptCost);
  try {
    const user = await User.create({ name, email, password_hash, role });
    return toPublicUser(user);
  } catch (err) {
    if (err instanceof UniqueConstraintError) {
      throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw err;
  }
}

async function listUsers({ page, page_size, role, is_active, q }) {
  const where = {};
  if (role) where.role = role;
  if (is_active !== undefined) where.is_active = is_active;
  if (q) {
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`; // escape LIKE wildcards typed by the user
    where[Op.or] = [{ name: { [Op.iLike]: pattern } }, { email: { [Op.iLike]: pattern } }];
  }
  const { rows, count } = await User.findAndCountAll({
    where,
    order: [['id', 'ASC']],
    limit: page_size,
    offset: (page - 1) * page_size,
  });
  return { data: rows.map(toPublicUser), page, page_size, total: count };
}

async function updateUser(id, changes) {
  return sequelize.transaction(async (transaction) => {
    // Lock every active admin first. Two admins demoting each other at the same moment
    // are serialized here, so the system can never end up with zero active admins.
    await sequelize.query(
      "SELECT id FROM users WHERE role = 'admin' AND is_active = TRUE ORDER BY id FOR UPDATE",
      { transaction, type: QueryTypes.SELECT },
    );

    const user = await User.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found');

    const next = {
      role: changes.role !== undefined ? changes.role : user.role,
      is_active: changes.is_active !== undefined ? changes.is_active : user.is_active,
    };

    const wasActiveAdmin = user.role === 'admin' && user.is_active;
    const staysActiveAdmin = next.role === 'admin' && next.is_active;
    if (wasActiveAdmin && !staysActiveAdmin) {
      const [{ others }] = await sequelize.query(
        "SELECT count(*)::int AS others FROM users WHERE role = 'admin' AND is_active = TRUE AND id <> :id",
        { transaction, replacements: { id }, type: QueryTypes.SELECT },
      );
      if (others === 0) throw new AppError(409, 'LAST_ADMIN', 'At least one active admin must remain');
    }

    const deactivating = user.is_active && next.is_active === false;
    await user.update(next, { transaction });

    if (deactivating) {
      // Kill every open session of this user right now (authenticate also re-checks is_active).
      await sequelize.query(
        'UPDATE sessions SET revoked_at = now() WHERE user_id = :id AND revoked_at IS NULL',
        { transaction, replacements: { id } },
      );
    }
    return toPublicUser(user);
  });
}

module.exports = { createStaff, listUsers, updateUser };