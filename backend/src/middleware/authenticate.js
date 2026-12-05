'use strict';

const env = require('../config/env');
const AppError = require('../errors/AppError');
const authService = require('../services/authService');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Reads the session cookie, checks it in PostgreSQL, and sets req.user.
// Any problem gives the same 401, so attackers learn nothing about why.
async function authenticate(req, res, next) {
  if (req.user) return next(); // already authenticated earlier in this request (e.g. router-level)
  const sessionId = req.cookies && req.cookies[env.sessionCookieName];
  if (typeof sessionId !== 'string' || !UUID_RE.test(sessionId)) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  }
  const user = await authService.findSessionUser(sessionId);
  if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  req.user = user;
  req.sessionId = sessionId;
  return next();
}

module.exports = { authenticate };