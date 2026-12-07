'use strict';

// The mock over real HTTP (needs the service's own dependencies: run inside the payment-mock
// container or after "npm install" in payment-mock/):  npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const pino = require('pino');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

let server;
let base;
let db;
const config = { noResponseMs: 400, responseDelayMs: 0, randomMode: false, randomDeclineRate: 0, randomTimeoutRate: 0 };

before(async () => {
  db = openDb(':memory:');
  const app = createApp({ db, config, logger: pino({ level: 'silent' }) });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); db.close(); });

const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
const charge = (key, card, extra = {}) => post('/charges', { idempotency_key: key, reservation_id: '1', amount: 60, card_number: card, ...extra });

test('health', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).checks.sqlite, 'up');
});

test('approved, declined, invalid card', async () => {
  const a = await charge('a1', '4242 4242 4242 4242');
  assert.equal(a.status, 201);
  assert.equal((await a.json()).charge.status, 'approved');
  const d = await (await charge('d1', '4000 0000 0000 0002')).json();
  assert.equal(d.charge.status, 'declined');
  assert.equal(d.charge.failure_reason, 'insufficient_funds');
  const r = await (await charge('r1', '1234 5678 9012 3456')).json();
  assert.equal(r.charge.status, 'rejected');
  assert.equal(r.charge.failure_reason, 'invalid_card');
});

test('same key twice never creates a second charge; GET returns it; the card number is never stored', async () => {
  assert.equal((await charge('dup', '4242424242424242')).status, 201);
  const again = await charge('dup', '4000000000000002');
  assert.equal(again.status, 200);
  assert.equal((await again.json()).charge.status, 'approved');
  assert.equal(db.prepare('SELECT count(*) AS n FROM charges WHERE idempotency_key = ?').get('dup').n, 1);
  const got = await (await fetch(`${base}/charges/dup`)).json();
  assert.equal(got.charge.card_last4, '4242');
  const raw = JSON.stringify(db.prepare('SELECT * FROM charges').all());
  assert.ok(!raw.includes('4242424242424242'));
  assert.equal((await fetch(`${base}/charges/nope`)).status, 404);
});

test('silent card: the answer is held back, the charge is pending meanwhile, then approved', async () => {
  const startedAt = Date.now();
  const res = await charge('slow', '4000 0000 0000 0119');
  assert.ok(Date.now() - startedAt >= 350, 'the mock must stay silent for noResponseMs');
  assert.equal((await res.json()).charge.status, 'approved');
});

test('silent card: asking while it is silent shows pending; cancel stops it for good', async () => {
  const pending = charge('slow2', '4000 0000 0000 0119');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await (await fetch(`${base}/charges/slow2`)).json()).charge.status, 'pending');
  const cancel = await (await post('/charges/slow2/cancel')).json();
  assert.equal(cancel.cancel_applied, true);
  assert.equal(cancel.charge.status, 'cancelled');
  await pending;
  assert.equal((await (await fetch(`${base}/charges/slow2`)).json()).charge.status, 'cancelled');
});

test('refund: approved ok (repeatable), declined 409, unknown 404', async () => {
  await charge('rf', '4242424242424242');
  assert.equal((await post('/charges/rf/refund')).status, 200);
  const again = await post('/charges/rf/refund');
  assert.equal(again.status, 200);
  assert.equal((await again.json()).charge.status, 'refunded');
  await charge('rf2', '4000000000000002');
  assert.equal((await post('/charges/rf2/refund')).status, 409);
  assert.equal((await post('/charges/none/refund')).status, 404);
});

test('invalid requests are 400', async () => {
  assert.equal((await post('/charges', { reservation_id: '1', amount: 5, card_number: '4242424242424242' })).status, 400);
  assert.equal((await charge('bad', '12')).status, 400);
  assert.equal((await post('/charges', { idempotency_key: 'x', reservation_id: '1', amount: -1, card_number: '4242424242424242' })).status, 400);
});

test('random mode is off unless BOTH the mock switch and the request header are on', async () => {
  const res = await charge('rm', '4000 0000 0000 0002', {}); // no header
  assert.equal((await res.json()).charge.status, 'declined', 'the card decides when random mode is not requested');
});
