'use strict';

// Phase 3 test: authentication, sessions, rate limiting and user management over real HTTP.
// Every account created here uses the @auth-test.local domain and is deleted at the end.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { QueryTypes } = require('sequelize');
const env = require('../src/config/env');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');

const ADMIN = { email: 'admin@dealdrop.test', password: 'Admin@12345' };
const MANAGER = { email: 'manager@dealdrop.test', password: 'Manager@12345' };
const CUSTOMER = { email: 'customer01@dealdrop.test', password: 'Customer@12345' };
const PASSWORD = 'Test-pass-123';

const startedAt = new Date(Date.now() - 2000);
const uniqueEmail = (tag) => `${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}@auth-test.local`;
const select = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

async function loginAs({ email, password }) {
  const res = await api('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return res.cookie;
}

async function registerCustomer(tag) {
  const email = uniqueEmail(tag);
  const res = await api('POST', '/auth/register', { body: { name: 'Test Customer', email, password: PASSWORD } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { email, id: res.body.user.id, cookie: res.cookie, res };
}

before(async () => { await startServer(); });

after(async () => {
  await sequelize.query("DELETE FROM users WHERE email LIKE '%@auth-test.local'"); // sessions cascade
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

// ------------------------------------------------------------------ register
test('register: creates a customer, sets an HttpOnly SameSite cookie, never returns the password hash', async () => {
  const { res, cookie } = await registerCustomer('reg');
  assert.equal(res.body.user.role, 'customer');
  assert.equal(res.body.user.password_hash, undefined);
  assert.equal(JSON.stringify(res.body).includes('$2'), false, 'no bcrypt hash may leak');

  const header = res.setCookies.find((c) => c.startsWith(`${env.sessionCookieName}=`));
  assert.match(header, /HttpOnly/i);
  assert.match(header, /SameSite=Lax/i);

  const me = await api('GET', '/auth/me', { cookie });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, res.body.user.email);
});

test('register: a "role" sent by the client is ignored (no privilege escalation)', async () => {
  const email = uniqueEmail('escalate');
  const res = await api('POST', '/auth/register', { body: { name: 'Sneaky', email, password: PASSWORD, role: 'admin' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.user.role, 'customer');
  const [row] = await select('SELECT role FROM users WHERE email = :email', { email });
  assert.equal(row.role, 'customer');
});

test('register: duplicate email is rejected, case-insensitively', async () => {
  const { email } = await registerCustomer('dup');
  const again = await api('POST', '/auth/register', { body: { name: 'Again', email: email.toUpperCase(), password: PASSWORD } });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'EMAIL_TAKEN');
});

test('register: validation errors (short password, bad email, 73-byte password, missing name)', async () => {
  const cases = [
    { name: 'A', email: uniqueEmail('v'), password: 'short' },
    { name: 'A', email: 'not-an-email', password: PASSWORD },
    { name: 'A', email: uniqueEmail('v'), password: 'x'.repeat(73) },
    { email: uniqueEmail('v'), password: PASSWORD },
  ];
  for (const body of cases) {
    const res = await api('POST', '/auth/register', { body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
  const notJson = await api('POST', '/auth/register', { headers: { 'Content-Type': 'application/json' } });
  assert.equal(notJson.status, 400);
});

// ------------------------------------------------------------------ login
test('login: seeded users can log in; wrong password and unknown email give the same 401', async () => {
  for (const account of [ADMIN, MANAGER, CUSTOMER]) {
    const res = await api('POST', '/auth/login', { body: account });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, account.email);
  }
  const wrongPassword = await api('POST', '/auth/login', { body: { email: ADMIN.email, password: 'wrong-password' } });
  const unknownEmail = await api('POST', '/auth/login', { body: { email: uniqueEmail('ghost'), password: 'whatever-123' } });
  assert.equal(wrongPassword.status, 401);
  assert.equal(unknownEmail.status, 401);
  assert.deepEqual(wrongPassword.body, unknownEmail.body);
  assert.equal(wrongPassword.body.error.code, 'INVALID_CREDENTIALS');
});

test('login: every login creates a brand-new session id', async () => {
  const first = await api('POST', '/auth/login', { body: CUSTOMER });
  const second = await api('POST', '/auth/login', { body: CUSTOMER });
  assert.notEqual(first.cookie, second.cookie);
});

// ------------------------------------------------------------------ sessions
test('me: no cookie, garbage cookie, and an unknown (well-formed) session id are all 401', async () => {
  const none = await api('GET', '/auth/me');
  const garbage = await api('GET', '/auth/me', { cookie: `${env.sessionCookieName}=not-a-uuid` });
  const unknown = await api('GET', '/auth/me', { cookie: `${env.sessionCookieName}=11111111-2222-4333-8444-555555555555` });
  for (const res of [none, garbage, unknown]) {
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'UNAUTHENTICATED');
  }
});

test('logout: revokes the session in the database, so the old cookie stops working', async () => {
  const { cookie } = await registerCustomer('logout');
  const out = await api('POST', '/auth/logout', { cookie });
  assert.equal(out.status, 204);

  const me = await api('GET', '/auth/me', { cookie });
  assert.equal(me.status, 401);

  const sessionId = cookie.split('=')[1];
  const [row] = await select('SELECT revoked_at FROM sessions WHERE id = :sessionId', { sessionId });
  assert.ok(row.revoked_at, 'revoked_at must be set in the database');
});

test('expired sessions are rejected', async () => {
  const { cookie } = await registerCustomer('expired');
  await sequelize.query("UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE id = :sessionId", {
    replacements: { sessionId: cookie.split('=')[1] },
  });
  const me = await api('GET', '/auth/me', { cookie });
  assert.equal(me.status, 401);
});

// ------------------------------------------------------------------ rate limit
test('login rate limit: after the maximum wrong attempts the API answers 429 with Retry-After', async () => {
  const { email } = await registerCustomer('ratelimit');
  for (let i = 1; i <= env.loginRateLimitMax; i += 1) {
    const res = await api('POST', '/auth/login', { body: { email, password: 'wrong-password' } });
    assert.equal(res.status, 401, `attempt ${i} should still be a normal 401`);
  }
  const blocked = await api('POST', '/auth/login', { body: { email, password: 'wrong-password' } });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.headers.get('retry-after')) > 0);

  // even the CORRECT password is refused while the window is open
  const correct = await api('POST', '/auth/login', { body: { email, password: PASSWORD } });
  assert.equal(correct.status, 429);
});

test('login rate limit: a successful login clears the failure counter', async () => {
  const { email } = await registerCustomer('ratereset');
  for (let i = 0; i < 3; i += 1) {
    const res = await api('POST', '/auth/login', { body: { email, password: 'wrong-password' } });
    assert.equal(res.status, 401);
  }
  const ok = await api('POST', '/auth/login', { body: { email, password: PASSWORD } });
  assert.equal(ok.status, 200);
  for (let i = 0; i < env.loginRateLimitMax; i += 1) {
    const res = await api('POST', '/auth/login', { body: { email, password: 'wrong-password' } });
    assert.equal(res.status, 401, 'counter should have restarted from zero');
  }
});

// ------------------------------------------------------------------ authorization on /users
test('users: unauthenticated -> 401, customer -> 403, deal manager -> 403', async () => {
  assert.equal((await api('GET', '/users')).status, 401);

  const customerCookie = await loginAs(CUSTOMER);
  const asCustomer = await api('GET', '/users', { cookie: customerCookie });
  assert.equal(asCustomer.status, 403);
  assert.equal(asCustomer.body.error.code, 'FORBIDDEN');

  const managerCookie = await loginAs(MANAGER);
  assert.equal((await api('GET', '/users', { cookie: managerCookie })).status, 403);
  assert.equal((await api('POST', '/users', { cookie: managerCookie, body: { name: 'X', email: uniqueEmail('x'), password: PASSWORD, role: 'admin' } })).status, 403);

  const target = await registerCustomer('forbidden-patch');
  const patch = await api('PATCH', `/users/${target.id}`, { cookie: customerCookie, body: { role: 'admin' } });
  assert.equal(patch.status, 403);
  const [row] = await select('SELECT role FROM users WHERE id = :id', { id: target.id });
  assert.equal(row.role, 'customer');
});

test('users: admin can list (paged + filtered) and create staff who can then log in', async () => {
  const adminCookie = await loginAs(ADMIN);

  const page = await api('GET', '/users?page=1&page_size=5&role=customer', { cookie: adminCookie });
  assert.equal(page.status, 200);
  assert.equal(page.body.data.length, 5);
  assert.ok(page.body.total >= 50);
  assert.ok(page.body.data.every((u) => u.role === 'customer' && u.password_hash === undefined));

  const search = await api('GET', '/users?q=customer01', { cookie: adminCookie });
  assert.equal(search.body.data.length, 1);
  assert.equal(search.body.data[0].email, CUSTOMER.email);

  assert.equal((await api('GET', '/users?page=0', { cookie: adminCookie })).status, 400);

  const email = uniqueEmail('staff');
  const created = await api('POST', '/users', { cookie: adminCookie, body: { name: 'New Manager', email, password: PASSWORD, role: 'deal_manager' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.user.role, 'deal_manager');
  assert.equal((await api('POST', '/auth/login', { body: { email, password: PASSWORD } })).status, 200);

  const duplicate = await api('POST', '/users', { cookie: adminCookie, body: { name: 'Dup', email, password: PASSWORD, role: 'deal_manager' } });
  assert.equal(duplicate.status, 409);

  const asCustomerRole = await api('POST', '/users', { cookie: adminCookie, body: { name: 'C', email: uniqueEmail('c'), password: PASSWORD, role: 'customer' } });
  assert.equal(asCustomerRole.status, 400, 'staff endpoint must refuse the customer role');
});

// ------------------------------------------------------------------ deactivation + role change
test('deactivate: an already-open session stops working immediately; login is refused; reactivation restores access', async () => {
  const adminCookie = await loginAs(ADMIN);
  const victim = await registerCustomer('deactivate');
  assert.equal((await api('GET', '/auth/me', { cookie: victim.cookie })).status, 200);

  const off = await api('PATCH', `/users/${victim.id}`, { cookie: adminCookie, body: { is_active: false } });
  assert.equal(off.status, 200);
  assert.equal(off.body.user.is_active, false);

  assert.equal((await api('GET', '/auth/me', { cookie: victim.cookie })).status, 401, 'open session must die at once');

  const login = await api('POST', '/auth/login', { body: { email: victim.email, password: PASSWORD } });
  assert.equal(login.status, 403);
  assert.equal(login.body.error.code, 'ACCOUNT_DEACTIVATED');

  const [open] = await select('SELECT count(*)::int AS n FROM sessions WHERE user_id = :id AND revoked_at IS NULL', { id: victim.id });
  assert.equal(open.n, 0, 'every session of a deactivated user must be revoked in the database');

  const on = await api('PATCH', `/users/${victim.id}`, { cookie: adminCookie, body: { is_active: true } });
  assert.equal(on.status, 200);
  assert.equal((await api('POST', '/auth/login', { body: { email: victim.email, password: PASSWORD } })).status, 200);
});

test('role change takes effect immediately on the user\'s open session', async () => {
  const adminCookie = await loginAs(ADMIN);
  const user = await registerCustomer('rolechange');
  assert.equal((await api('GET', '/auth/me', { cookie: user.cookie })).body.user.role, 'customer');

  const promoted = await api('PATCH', `/users/${user.id}`, { cookie: adminCookie, body: { role: 'deal_manager' } });
  assert.equal(promoted.status, 200);
  assert.equal((await api('GET', '/auth/me', { cookie: user.cookie })).body.user.role, 'deal_manager');

  assert.equal((await api('PATCH', '/users/999999', { cookie: adminCookie, body: { role: 'customer' } })).status, 404);
  assert.equal((await api('PATCH', `/users/${user.id}`, { cookie: adminCookie, body: {} })).status, 400);
  assert.equal((await api('PATCH', '/users/abc', { cookie: adminCookie, body: { role: 'customer' } })).status, 400);
});

test('the last active admin cannot be deactivated or demoted', async () => {
  const seedAdminCookie = await loginAs(ADMIN);
  const tempEmail = uniqueEmail('tempadmin');
  const created = await api('POST', '/users', { cookie: seedAdminCookie, body: { name: 'Temp Admin', email: tempEmail, password: PASSWORD, role: 'admin' } });
  assert.equal(created.status, 201);
  const tempId = created.body.user.id;
  const tempCookie = await loginAs({ email: tempEmail, password: PASSWORD });
  const seedAdminId = (await api('GET', '/auth/me', { cookie: seedAdminCookie })).body.user.id;

  try {
    // Two admins exist, so deactivating the seed admin is allowed...
    const off = await api('PATCH', `/users/${seedAdminId}`, { cookie: tempCookie, body: { is_active: false } });
    assert.equal(off.status, 200);

    // ...but now the temp admin is the LAST active admin and is protected.
    const deactivate = await api('PATCH', `/users/${tempId}`, { cookie: tempCookie, body: { is_active: false } });
    assert.equal(deactivate.status, 409);
    assert.equal(deactivate.body.error.code, 'LAST_ADMIN');

    const demote = await api('PATCH', `/users/${tempId}`, { cookie: tempCookie, body: { role: 'customer' } });
    assert.equal(demote.status, 409);
    assert.equal(demote.body.error.code, 'LAST_ADMIN');

    const [row] = await select('SELECT role, is_active FROM users WHERE id = :id', { id: tempId });
    assert.deepEqual({ role: row.role, is_active: row.is_active }, { role: 'admin', is_active: true });
  } finally {
    // Always give the seed admin back, whatever happened above.
    await sequelize.query("UPDATE users SET is_active = TRUE WHERE email = 'admin@dealdrop.test'");
  }
});

// ------------------------------------------------------------------ docs
test('docs: /openapi.json and /docs are served', async () => {
  const spec = await api('GET', '/openapi.json');
  assert.equal(spec.status, 200);
  assert.equal(spec.body.openapi, '3.0.3');
  for (const path of ['/auth/register', '/auth/login', '/auth/logout', '/auth/me', '/users', '/users/{id}', '/health']) {
    assert.ok(spec.body.paths[path], `${path} is missing from the OpenAPI spec`);
  }
  const ui = await api('GET', '/docs/');
  assert.equal(ui.status, 200);
});