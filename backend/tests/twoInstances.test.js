'use strict';

// TWO API INSTANCES. Two real, separate API processes (own memory, own port, own database pool)
// are started next to each other and the guarantees are checked ACROSS them.
// If any business state lived in one process's memory, these tests would fail.
//
//   instance A  http://127.0.0.1:4101   (child process)
//   instance B  http://127.0.0.1:4102   (child process)
//
// The test process also starts a third, in-process server, but only for set-up (admin login and
// the fixtures). Its session cookie works on A and B too, which is the first proof.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const env = require('../src/config/env');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');

const FX = createFixtures('TWOINST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const PORTS = [4101, 4102];
const BASES = PORTS.map((p) => `http://127.0.0.1:${p}`);
const children = [];
const c = {};

// ---- starting and stopping the two instances
function startInstance(port) {
  let stderr = '';
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, API_PORT: String(port), LOG_LEVEL: 'silent', DB_POOL_MAX: '8', SERVICE_NAME: `api-test-${port}` },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (d) => { stderr += d; });
  child.exited = false;
  child.on('exit', () => { child.exited = true; });
  child.getStderr = () => stderr;
  return child;
}

async function waitHealthy(base, child) {
  for (let i = 0; i < 150; i += 1) {
    if (child.exited) throw new Error(`instance on ${base} exited early: ${child.getStderr()}`);
    try { if ((await fetch(`${base}/health`)).ok) return; } catch (e) { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`instance on ${base} did not become healthy`);
}

// ---- a tiny client that can talk to ANY base url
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
  const cookieHeader = res.headers.getSetCookie().map((x) => x.split(';')[0]).find((x) => x.startsWith(`${env.sessionCookieName}=`));
  return { status: res.status, body: json, headers: res.headers, cookie: cookieHeader };
}

async function loginVia(base, account) {
  const res = await call(base, 'POST', '/auth/login', { body: account });
  assert.equal(res.status, 200, `login via ${base}: ${JSON.stringify(res.body)}`);
  return res.cookie;
}

const countBy = (items, fn) => items.reduce((acc, item) => { const k = fn(item); acc[k] = (acc[k] || 0) + 1; return acc; }, {});

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  PORTS.forEach((p) => children.push(startInstance(p)));
  await Promise.all(BASES.map((b, i) => waitHealthy(b, children[i])));
});

after(async () => {
  for (const child of children) child.kill('SIGKILL');
  await FX.cleanup();
  await sequelize.query("DELETE FROM users WHERE email LIKE 'twoinst-%@rtest.local'");
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

test('two separate instances are running and healthy', async () => {
  for (const base of BASES) {
    const res = await call(base, 'GET', '/health');
    assert.equal(res.status, 200);
  }
  assert.notEqual(children[0].pid, children[1].pid);
  assert.notEqual(children[0].pid, process.pid);
});

test('SESSIONS: a login on instance A works on B, and a logout on B ends the session on A', async () => {
  const cookie = await loginVia(BASES[0], customerAccount(41));
  const onB = await call(BASES[1], 'GET', '/auth/me', { cookie });
  assert.equal(onB.status, 200);
  assert.equal(onB.body.user.email, customerAccount(41).email);

  assert.equal((await call(BASES[1], 'POST', '/auth/logout', { cookie })).status, 204);
  assert.equal((await call(BASES[0], 'GET', '/auth/me', { cookie })).status, 401, 'A must see the revocation done on B');
});

test('DEACTIVATION: an admin action on A locks the user out on B immediately', async () => {
  const email = `twoinst-${FX.run}@rtest.local`;
  const reg = await call(BASES[0], 'POST', '/auth/register', { body: { name: 'Two Instance User', email, password: 'Test-pass-123' } });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const { cookie } = reg;
  assert.equal((await call(BASES[1], 'GET', '/auth/me', { cookie })).status, 200);

  const userId = reg.body.user.id;
  const off = await call(BASES[0], 'PATCH', `/users/${userId}`, { cookie: c.admin, body: { is_active: false } });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((await call(BASES[1], 'GET', '/auth/me', { cookie })).status, 401, 'the open session must stop working on B at once');
  assert.equal((await call(BASES[1], 'POST', '/auth/login', { body: { email, password: 'Test-pass-123' } })).status, 403);
});

test('NO OVERSELLING across instances: 40 customers x 3 parallel requests, split over A and B, 20 units, limit 2', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 20, per_customer_limit: 2, hold_minutes: 10 });
  const cookies = await Promise.all(Array.from({ length: 40 }, (_, i) => loginVia(BASES[i % 2], customerAccount(i + 1))));

  const jobs = [];
  cookies.forEach((cookie, i) => {
    for (let j = 0; j < 3; j += 1) {
      const instance = (i + j) % 2;
      jobs.push(call(BASES[instance], 'POST', `/deals/${deal.id}/reservations`, { cookie, body: { quantity: 1 }, key: FX.nextKey('two') })
        .then((r) => ({ ...r, instance, customer: i })));
    }
  });
  const results = await Promise.all(jobs);

  const created = results.filter((r) => r.status === 201);
  assert.equal(created.length, 20, `exactly the 20 units must be reserved, got ${created.length}`);
  assert.ok(Object.values(countBy(created, (r) => r.customer)).every((n) => n <= 2), 'no customer may exceed the limit of 2');
  assert.ok(results.some((r) => r.instance === 0) && results.some((r) => r.instance === 1), 'both instances must have served requests');
  assert.ok(created.some((r) => r.instance === 0) && created.some((r) => r.instance === 1), 'winners must come from both instances');
  const refusals = countBy(results.filter((r) => r.status !== 201), (r) => r.body && r.body.error && r.body.error.code);
  for (const code of Object.keys(refusals)) assert.ok(['SOLD_OUT', 'LIMIT_REACHED', 'INSUFFICIENT_STOCK'].includes(code), `unexpected refusal ${code}`);

  const row = await FX.getDeal(deal.id);
  assert.equal(row.available_stock, 0);
  assert.equal(row.held_stock, 20);
  assert.equal(row.status, 'SOLD_OUT');
  const perUser = await select(
    "SELECT user_id, SUM(quantity)::int AS units FROM reservations WHERE deal_id = :id AND status IN ('ACTIVE_HOLD','PAYMENT_PENDING','CONFIRMED') GROUP BY user_id HAVING SUM(quantity) > 2",
    { id: deal.id },
  );
  assert.deepEqual(perUser, [], 'limit breach in the database');
  await FX.assertBalanced(c.admin, deal.id);
});

test('IDEMPOTENCY across instances: one key sent 20 times at once to A and B creates exactly one reservation', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10, per_customer_limit: 2, hold_minutes: 10 });
  const cookie = await loginVia(BASES[0], customerAccount(42));
  const key = FX.nextKey('same');
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    call(BASES[i % 2], 'POST', `/deals/${deal.id}/reservations`, { cookie, body: { quantity: 1 }, key })));

  const ok = results.filter((r) => r.status === 201);
  assert.ok(ok.length >= 1, `at least one request must succeed: ${JSON.stringify(results.map((r) => r.status))}`);
  assert.equal(new Set(ok.map((r) => r.body.reservation.id)).size, 1, 'every success must be the SAME reservation');
  for (const r of results.filter((x) => x.status !== 201)) assert.equal(r.body.error.code, 'IDEMPOTENCY_IN_PROGRESS');

  const [count] = await select('SELECT count(*)::int AS n FROM reservations WHERE deal_id = :id', { id: deal.id });
  assert.equal(count.n, 1, 'exactly one reservation row');

  // a later retry on the other instance gets the stored answer back
  const again = await call(BASES[1], 'POST', `/deals/${deal.id}/reservations`, { cookie, body: { quantity: 1 }, key });
  assert.equal(again.status, 201);
  assert.equal(again.body.reservation.id, ok[0].body.reservation.id);
  assert.equal(again.headers.get('idempotent-replayed'), 'true');
  await FX.assertBalanced(c.admin, deal.id);
});

test('LOGIN RATE LIMIT is shared: wrong passwords alternating between A and B are counted together', async () => {
  const email = `twoinst-limit-${FX.run}@rtest.local`; // does not exist; the limiter counts per (ip + email)
  const max = env.loginRateLimitMax;
  const statuses = [];
  for (let i = 0; i < max + 3; i += 1) {
    statuses.push((await call(BASES[i % 2], 'POST', '/auth/login', { body: { email, password: 'wrong-password-1' } })).status);
  }
  assert.deepEqual(statuses.slice(0, max), Array(max).fill(401), 'the first attempts are plain 401s');
  assert.deepEqual(statuses.slice(max), [429, 429, 429], 'after the maximum, BOTH instances answer 429 (the counter is in Redis)');
});

test('PAYMENT across instances: reserve on A, pay on B, read on A; the same pay key on A is replayed', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 5, per_customer_limit: 2, hold_minutes: 10 });
  const cookie = await loginVia(BASES[0], customerAccount(43));
  const reserved = await call(BASES[0], 'POST', `/deals/${deal.id}/reservations`, { cookie, body: { quantity: 1 }, key: FX.nextKey('pay-res') });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.body));
  const id = reserved.body.reservation.id;

  const payKey = FX.nextKey('pay');
  const paid = await call(BASES[1], 'POST', `/reservations/${id}/pay`, { cookie, body: { card_number: '4242424242424242' }, key: payKey });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));

  const read = await call(BASES[0], 'GET', `/reservations/${id}`, { cookie });
  assert.equal(read.body.reservation.status, 'CONFIRMED');
  assert.equal(read.body.reservation.payments.length, 1);

  const replay = await call(BASES[0], 'POST', `/reservations/${id}/pay`, { cookie, body: { card_number: '4242424242424242' }, key: payKey });
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  const [payments] = await select('SELECT count(*)::int AS n FROM payments WHERE reservation_id = :id', { id });
  assert.equal(payments.n, 1, 'only one charge');
  await FX.assertBalanced(c.admin, deal.id);
});
