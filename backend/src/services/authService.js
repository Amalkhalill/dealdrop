'use strict';

const bcrypt = require('bcrypt');
const { QueryTypes, UniqueConstraintError } = require('sequelize');
const env = require('../config/env');
const AppError = require('../errors/AppError');
const { sequelize, User } = require('../models');
const { ROLES } = require('../domain/constants');
const rateLimiter = require('./rateLimiter');

// A real bcrypt hash of a throw-away password. For an unknown email we still run
// bcrypt.compare against it, so "unknown email" and "wrong password" take the same
// time and the response cannot be used to discover which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', env.bcryptCost);

function toPublicUser(user) {
  return { id: user.id, name: user.name, email: user.email, role: user.role, is_active: user.is_active };
}

// Session expiry uses the DATABASE clock (now()), never the app's clock.
async function createSession(userId) {
  const [row] = await sequelize.query(
    `INSERT INTO sessions (user_id, expires_at)
     VALUES (:userId, now() + (:hours * interval '1 hour'))
     RETURNING id, expires_at`,
    { replacements: { userId, hours: env.sessionTtlHours }, type: QueryTypes.SELECT },
  );
  return row;
}

// Used on EVERY request. One query checks: session exists, not revoked, not expired,
// and the user is still active. So deactivating a user locks them out immediately.
async function findSessionUser(sessionId) {
  const rows = await sequelize.query(
    `SELECT u.id, u.name, u.email, u.role, u.is_active
       FROM sessions s
       JOIN users u ON u.id = s.user_id
      WHERE s.id = :sessionId
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND u.is_active = TRUE`,
    { replacements: { sessionId }, type: QueryTypes.SELECT },
  );
  return rows[0] || null;
}

async function register({ name, email, password }) {
  const password_hash = await bcrypt.hash(password, env.bcryptCost);
  let user;
  try {
    // Role is ALWAYS customer here. Nothing the client sends can change that.
    user = await User.create({ name, email, password_hash, role: ROLES.CUSTOMER });
  } catch (err) {
    if (err instanceof UniqueConstraintError) {
      throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    }
    throw err;
  }
  const session = await createSession(user.id);
  return { user: toPublicUser(user), session };
}

async function login({ email, password, ip }) {
  // Rate limit per (ip + email): slows password guessing on one account from one place
  // without blocking other customers who share the same network.
  const limiterId = `${ip}|${email}`;
  await rateLimiter.hit('login', limiterId, {
    max: env.loginRateLimitMax,
    windowSeconds: env.loginRateLimitWindowSeconds,
  });

  const user = await User.unscoped().findOne({ where: { email } });
  const passwordOk = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !passwordOk) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
  }
  if (!user.is_active) {
    throw new AppError(403, 'ACCOUNT_DEACTIVATED', 'This account has been deactivated');
  }

  await rateLimiter.reset('login', limiterId); // a correct login clears the failure counter
  const session = await createSession(user.id); // always a NEW session (no session fixation)
  return { user: toPublicUser(user), session };
}

async function logout(sessionId) {
  await sequelize.query(
    'UPDATE sessions SET revoked_at = now() WHERE id = :sessionId AND revoked_at IS NULL',
    { replacements: { sessionId } },
  );
}

module.exports = { register, login, logout, findSessionUser, toPublicUser };