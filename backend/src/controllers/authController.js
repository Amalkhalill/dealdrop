'use strict';

const env = require('../config/env');
const authService = require('../services/authService');

// HttpOnly: JavaScript in the page cannot read the cookie (protects against XSS theft).
// SameSite=Lax: other websites cannot make the browser send it on cross-site POSTs.
// Secure: only over HTTPS; switched on in production through SESSION_COOKIE_SECURE.
const cookieBase = {
  httpOnly: true,
  sameSite: 'lax',
  secure: env.sessionCookieSecure,
  path: '/',
};

function setSessionCookie(res, session) {
  res.cookie(env.sessionCookieName, session.id, { ...cookieBase, maxAge: env.sessionTtlHours * 60 * 60 * 1000 });
}

async function register(req, res) {
  const { user, session } = await authService.register(req.valid.body);
  setSessionCookie(res, session);
  res.status(201).json({ user });
}

async function login(req, res) {
  const { user, session } = await authService.login({ ...req.valid.body, ip: req.ip });
  setSessionCookie(res, session);
  res.json({ user });
}

async function logout(req, res) {
  await authService.logout(req.sessionId);
  res.clearCookie(env.sessionCookieName, cookieBase);
  res.status(204).end();
}

function me(req, res) {
  res.json({ user: req.user });
}

module.exports = { register, login, logout, me };