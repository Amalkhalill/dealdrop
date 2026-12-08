'use strict';

// TWO API INSTANCES + REAL-TIME. Two separate API processes, each with its own SSE connections and
// its own PostgreSQL LISTEN connection. Anything that happens through one instance must reach the
// browsers connected to the OTHER one, because the announcement comes from PostgreSQL, not from
// the memory of the instance that handled the request.
//
//   instance A  http://127.0.0.1:4111      instance B  http://127.0.0.1:4112
//   (the test process itself also runs an in-process API, only for set-up of deals and logins)

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const env = require('../src/config/env');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer } = require('./helpers/http');
const { ACCOUNTS, customerAccount, loginAs, createFixtures } = require('./helpers/fixtures');
const { openStream, sleep } = require('./helpers/sse');

const FX = createFixtures('TWOINSTRT-DEAL');
const startedAt = new Date(Date.now() - 2000);
const PORTS = [4111, 4112];
const [A, B] = PORTS.map((p) => `http://127.0.0.1:${p}`);
const children = [];
const open = [];
const c = {};

function startInstance(port) {
  let stderr = '';
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, API_PORT: String(port), LOG_LEVEL: 'silent', DB_POOL_MAX: '8', SERVICE_NAME: `api-rt-${port}`, SSE_HEARTBEAT_MS: '300', SSE_COALESCE_MS: '50' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (d) => { stderr += d; });
  child.exited = false;
  child.on('exit', (code) => { child.exited = true; child.exitCode2 = code; });
  child.getStderr = () => stderr;
  return child;
}

async function waitHealthy(base, child) {
  for (let i = 0; i < 150; i += 1) {
    if (child.exited) throw new Error(`instance on ${base} exited early: ${child.getStderr()}`);
    try { if ((await fetch(`${base}/health`)).ok) return; } catch (e) { /* not up yet */ }
    await sleep(200); // eslint-disable-line no-await-in-loop
  }
  throw new Error(`instance on ${base} did not become healthy`);
}

async function call(base, method, urlPath, { cookie, body, key } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
  return { status: res.status, body: json };
}
const reserveVia = (base, cookie, dealId, quantity = 1) => call(base, 'POST', `/deals/${dealId}/reservations`, { cookie, body: { quantity }, key: FX.nextKey('r') });
const cancelVia = (base, cookie, id) => call(base, 'POST', `/reservations/${id}/cancel`, { cookie });
const joinVia = (base, cookie, dealId) => call(base, 'POST', `/deals/${dealId}/waitlist`, { cookie, key: FX.nextKey('w') });
const stream = async (base, cookie) => { const s = await openStream(cookie, { baseUrl: base }); open.push(s); return s; };

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  for (let n = 1; n <= 6; n += 1) c[n] = await loginAs(customerAccount(n)); // eslint-disable-line no-await-in-loop
  PORTS.forEach((p) => children.push(startInstance(p)));
  await Promise.all([A, B].map((b, i) => waitHealthy(b, children[i])));
});

after(async () => {
  await Promise.all(open.map((s) => (s.close ? s.close() : null)));
  for (const child of children) child.kill('SIGKILL');
  await FX.cleanup();
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

test('a reservation made on instance B is pushed to a viewer connected to instance A (and the other way round)', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 6, per_customer_limit: 3 });
  await sleep(250);
  const viewerA = await stream(A, c[1]);
  const viewerB = await stream(B, c[2]);
  await Promise.all([viewerA, viewerB].map((v) => v.waitFor((e) => e.event === 'ready')));

  assert.equal((await reserveVia(B, c[3], deal.id, 2)).status, 201);
  await viewerA.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.available_stock === 4);
  await viewerB.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.available_stock === 4);

  await sleep(100);
  assert.equal((await reserveVia(A, c[4], deal.id, 1)).status, 201);
  await viewerA.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.available_stock === 3);
  await viewerB.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.available_stock === 3);
});

test('private events follow the user across instances and never reach other users', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 6, per_customer_limit: 3 });
  await sleep(250);
  const mineA = await stream(A, c[1]); // customer 1 has a tab on each instance
  const mineB = await stream(B, c[1]);
  const otherA = await stream(A, c[2]);
  const otherB = await stream(B, c[2]);
  await Promise.all([mineA, mineB, otherA, otherB].map((s) => s.waitFor((e) => e.event === 'ready')));

  const res = await reserveVia(B, c[1], deal.id, 1); // made through instance B
  const rid = res.body.reservation.id;
  for (const s of [mineA, mineB]) await s.waitFor((e) => e.event === 'user' && e.data.type === 'reservation' && e.data.id === rid); // eslint-disable-line no-await-in-loop
  await otherA.waitFor((e) => e.event === 'deal' && e.data.id === deal.id); // their streams work (public event)
  await otherB.waitFor((e) => e.event === 'deal' && e.data.id === deal.id);
  await sleep(300);
  assert.deepEqual(otherA.of('user'), []);
  assert.deepEqual(otherB.of('user'), []);
});

test('waitlist offer: a cancel through instance B notifies the waiting customer who is connected to instance A', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 2, per_customer_limit: 2 });
  const r1 = await reserveVia(A, c[1], deal.id, 1);
  assert.equal((await reserveVia(A, c[2], deal.id, 1)).status, 201);
  assert.equal((await joinVia(B, c[5], deal.id)).status, 201);
  await sleep(250);
  const waiter = await stream(A, c[5]);
  await waiter.waitFor((e) => e.event === 'ready');

  assert.equal((await cancelVia(B, c[1], r1.body.reservation.id)).status, 200);
  const note = await waiter.waitFor((e) => e.event === 'user' && e.data.type === 'notification');
  assert.equal(note.data.kind, 'OFFER_RECEIVED');
  await waiter.waitFor((e) => e.event === 'user' && e.data.type === 'reservation' && e.data.status === 'OFFERED');
});

test('logging out on instance B closes the open stream on instance A (the session is checked in PostgreSQL)', async () => {
  const cookie = await loginAs(customerAccount(6));
  const s = await stream(A, cookie);
  await s.waitFor((e) => e.event === 'ready');
  assert.equal((await call(B, 'POST', '/auth/logout', { cookie })).status, 204);
  assert.equal(await s.waitClosed(4000), true);
  assert.equal(s.of('logout').length, 1);
});

test('graceful shutdown: SIGTERM ends the instance\'s open streams with a goodbye and the process exits cleanly', async () => {
  const viewerB = await stream(B, c[1]);
  const viewerA = await stream(A, c[2]);
  await Promise.all([viewerA, viewerB].map((v) => v.waitFor((e) => e.event === 'ready')));
  const start = Date.now();
  children[1].kill('SIGTERM'); // instance B
  assert.equal(await viewerB.waitClosed(4000), true, 'the stream on the stopped instance ended');
  assert.equal(viewerB.of('bye')[0].reason, 'server_shutdown');
  for (let i = 0; i < 60 && !children[1].exited; i += 1) await sleep(100); // eslint-disable-line no-await-in-loop
  assert.equal(children[1].exited, true, 'process exited');
  assert.equal(children[1].exitCode2, 0, 'exit code 0 (not the 10 s forced kill)');
  assert.ok(Date.now() - start < 8000, 'shutdown did not hang on the open stream');
  assert.equal(viewerA.closed, false, 'the other instance is not affected');
});
