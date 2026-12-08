'use strict';

// Starts the real Express app on a random local port and talks to it over real HTTP.
const env = require('../../src/config/env');
const { createApp, healthRedis } = require('../../src/app');
const { sequelize } = require('../../src/db/sequelize');
const { closeRateLimiter } = require('../../src/services/rateLimiter');
const hub = require('../../src/realtime');

let server = null;
let baseUrl = '';

async function startServer() {
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  await hub.start();
  return baseUrl;
}

async function stopServer() {
  await hub.stop();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  healthRedis.disconnect();
  await closeRateLimiter();
  await sequelize.close();
}

// Returns { status, body, headers, setCookies, cookie } where `cookie` is "name=value" of the session cookie.
async function api(method, path, { body, cookie, headers = {} } = {}) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
  const setCookies = res.headers.getSetCookie();
  const sessionCookie = setCookies.map((c) => c.split(';')[0]).find((c) => c.startsWith(`${env.sessionCookieName}=`));
  return { status: res.status, body: json, headers: res.headers, setCookies, cookie: sessionCookie };
}

const getBaseUrl = () => baseUrl;

module.exports = { startServer, stopServer, api, getBaseUrl };
