'use strict';

const env = require('../config/env');
const logger = require('../config/logger');

// The only code that talks to the payment mock over HTTP. It is ALWAYS called outside any
// database transaction, and it never throws: every answer is one of
//   result / found / ok   the provider answered
//   not_found             the provider has no such charge
//   unavailable           we do NOT KNOW (timeout, connection refused, 5xx). Never a "no".
// The card number is only ever put in the request body; it is never logged.

const settings = { baseUrl: env.paymentMockUrl, timeoutMs: env.paymentClientTimeoutMs };

// Tests point the client at a dead address (to simulate "mock is down") or shorten the timeout.
function configure(next) { Object.assign(settings, next); }
function reset() { settings.baseUrl = env.paymentMockUrl; settings.timeoutMs = env.paymentClientTimeoutMs; }

async function call(method, path, { body, headers } = {}) {
  try {
    const res = await fetch(`${settings.baseUrl}${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(settings.timeoutMs),
    });
    let json = null;
    try { json = await res.json(); } catch (e) { /* no body */ }
    return { status: res.status, json };
  } catch (err) {
    logger.warn({ method, path: path.split('/').slice(0, 3).join('/'), reason: err.name === 'TimeoutError' ? 'timeout' : (err.cause && err.cause.code) || err.message }, 'payment provider call failed');
    return { status: 0, json: null };
  }
}

const unavailable = (r) => ({ kind: 'unavailable', httpStatus: r.status });
const keyPath = (key) => `/charges/${encodeURIComponent(key)}`;

async function createCharge({ chargeKey, reservationId, amount, cardNumber, random }) {
  const r = await call('POST', '/charges', {
    body: { idempotency_key: chargeKey, reservation_id: String(reservationId), amount: Number(amount), card_number: cardNumber },
    headers: random ? { 'X-Payment-Mode': 'random' } : undefined,
  });
  if ((r.status === 200 || r.status === 201) && r.json && r.json.charge) return { kind: 'result', charge: r.json.charge };
  return unavailable(r);
}

async function getCharge(chargeKey) {
  const r = await call('GET', keyPath(chargeKey));
  if (r.status === 200 && r.json && r.json.charge) return { kind: 'found', charge: r.json.charge };
  if (r.status === 404) return { kind: 'not_found' };
  return unavailable(r);
}

// "Please stop this charge if it is still pending." The answer shows the charge as it is NOW.
async function cancelCharge(chargeKey) {
  const r = await call('POST', `${keyPath(chargeKey)}/cancel`);
  if (r.status === 200 && r.json && r.json.charge) return { kind: 'found', charge: r.json.charge, cancelApplied: Boolean(r.json.cancel_applied) };
  if (r.status === 404) return { kind: 'not_found' };
  return unavailable(r);
}

async function refundCharge(chargeKey) {
  const r = await call('POST', `${keyPath(chargeKey)}/refund`);
  if (r.status === 200 && r.json && r.json.charge) return { kind: 'ok', charge: r.json.charge };
  if (r.status === 409) return { kind: 'not_refundable' };
  if (r.status === 404) return { kind: 'not_found' };
  return unavailable(r);
}

module.exports = { createCharge, getCharge, cancelCharge, refundCharge, configure, reset };
