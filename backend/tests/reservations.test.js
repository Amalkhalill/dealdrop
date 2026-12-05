'use strict';

// Phase 5 test: reserve, limit, sold out, cancel, idempotency, history, ledger and reconciliation
// over real HTTP and a real PostgreSQL. Test deals are titled "RTEST-DEAL ..." and removed at the end.
// (The parallel/race tests are in concurrency.test.js.)

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');

const FX = createFixtures('RTEST-DEAL');
const PASSWORD = 'Test-pass-123';
const startedAt = new Date(Date.now() - 2000);
const c = {}; // cookies and ids

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  c.c1 = await loginAs(customerAccount(1));
  c.c2 = await loginAs(customerAccount(2));
  c.c1Id = (await api('GET', '/auth/me', { cookie: c.c1 })).body.user.id;
  c.c2Id = (await api('GET', '/auth/me', { cookie: c.c2 })).body.user.id;
  c.managerId = (await api('GET', '/auth/me', { cookie: c.manager })).body.user.id;

  const email = `rtest-mgr-${FX.run}@rtest.local`;
  const created = await api('POST', '/users', {
    cookie: c.admin, body: { name: 'Other Manager', email, password: PASSWORD, role: 'deal_manager' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  c.otherManager = await loginAs({ email, password: PASSWORD });
});

after(async () => {
  await FX.cleanup();
  await sequelize.query("DELETE FROM users WHERE email LIKE '%@rtest.local'");
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

// ------------------------------------------------------------------ reserve: the happy path
test('reserve: stock, hold, history and ledger are all written together', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10, hold_minutes: 10 });
  const res = await FX.reserve(c.c1, deal.id, 2);
  assert.equal(res.status, 201, JSON.stringify(res.body));

  const r = res.body.reservation;
  assert.equal(r.status, 'ACTIVE_HOLD');
  assert.equal(r.quantity, 2);
  assert.equal(r.user_id, c.c1Id);
  assert.equal(r.deal_id, deal.id);
  const msLeft = Date.parse(r.expires_at) - Date.now();
  assert.ok(msLeft > 9 * 60 * 1000 && msLeft <= 10 * 60 * 1000 + 5000, `hold should last about 10 minutes, got ${msLeft} ms`);

  const row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock, row.sold_stock, row.status], [8, 2, 0, 'LIVE']);

  const events = await select('SELECT from_status, to_status FROM reservation_events WHERE reservation_id = :id', { id: r.id });
  assert.deepEqual(events, [{ from_status: null, to_status: 'ACTIVE_HOLD' }]);

  const ledger = await select('SELECT entry_type, delta_available, delta_held, delta_sold, actor_type, actor_id FROM ledger_entries WHERE reservation_id = :id', { id: r.id });
  assert.deepEqual(ledger, [{ entry_type: 'reserve', delta_available: -2, delta_held: 2, delta_sold: 0, actor_type: 'user', actor_id: c.c1Id }]);

  await FX.assertBalanced(c.admin, deal.id);
});

test('reserve: the Idempotency-Key header is required and must be well-formed', async () => {
  const deal = await FX.createLiveDeal(c.manager);
  const missing = await api('POST', `/deals/${deal.id}/reservations`, { cookie: c.c1, body: { quantity: 1 } });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');

  for (const key of ['has a space', 'x'.repeat(201)]) {
    const res = await api('POST', `/deals/${deal.id}/reservations`, { cookie: c.c1, body: { quantity: 1 }, headers: { 'Idempotency-Key': key } });
    assert.equal(res.status, 400, `key "${key.slice(0, 20)}"`);
  }
  assert.equal((await FX.getDeal(deal.id)).available_stock, 10, 'rejected requests must not touch stock');
});

test('reserve: quantity validation', async () => {
  const deal = await FX.createLiveDeal(c.manager);
  for (const body of [{ quantity: 0 }, { quantity: -1 }, { quantity: 1.5 }, { quantity: '2' }, {}, { quantity: 101 }, { quantity: 1, extra: true }]) {
    const res = await api('POST', `/deals/${deal.id}/reservations`, { cookie: c.c1, body, headers: { 'Idempotency-Key': FX.nextKey('v') } });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal((await api('POST', '/deals/abc/reservations', { cookie: c.c1, body: { quantity: 1 }, headers: { 'Idempotency-Key': FX.nextKey('v') } })).status, 400);
});

test('reserve: who and what is allowed (role, login, draft, not live, ended, missing deal)', async () => {
  const live = await FX.createLiveDeal(c.manager);
  for (const cookie of [c.admin, c.manager]) {
    const res = await FX.reserve(cookie, live.id, 1);
    assert.equal(res.status, 403, 'staff may never reserve');
    assert.equal(res.body.error.code, 'FORBIDDEN');
  }
  assert.equal((await FX.reserve(undefined, live.id, 1)).status, 401);

  const draft = await FX.createDraftDeal(c.manager);
  assert.equal((await FX.reserve(c.c1, draft.id, 1)).status, 404, 'a draft does not exist for customers');

  const scheduled = await FX.createScheduledDeal(c.manager);
  const notLive = await FX.reserve(c.c1, scheduled.id, 1);
  assert.equal(notLive.status, 409);
  assert.equal(notLive.body.error.code, 'DEAL_NOT_LIVE');

  const ended = await FX.createLiveDeal(c.manager);
  assert.equal((await api('POST', `/deals/${ended.id}/end`, { cookie: c.manager })).status, 200);
  assert.equal((await FX.reserve(c.c1, ended.id, 1)).body.error.code, 'DEAL_NOT_LIVE');

  const overdue = await FX.createLiveDeal(c.manager);
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: overdue.id } });
  assert.equal((await FX.reserve(c.c1, overdue.id, 1)).body.error.code, 'DEAL_NOT_LIVE', 'an expired window is refused even before the sweep ends the deal');

  assert.equal((await FX.reserve(c.c1, 2000000000, 1)).status, 404);
  assert.equal((await FX.getDeal(live.id)).available_stock, 10);
});

// ------------------------------------------------------------------ limits and stock
test('limit: counts ACTIVE_HOLD + PAYMENT_PENDING + CONFIRMED, ignores CANCELLED; a refused request costs no stock', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 20, per_customer_limit: 3 });

  const first = (await FX.reserve(c.c1, deal.id, 1)).body.reservation;
  await sequelize.query("UPDATE reservations SET status = 'PAYMENT_PENDING' WHERE id = :id", { replacements: { id: first.id } });
  const second = (await FX.reserve(c.c1, deal.id, 1)).body.reservation;
  await sequelize.query("UPDATE reservations SET status = 'CONFIRMED' WHERE id = :id", { replacements: { id: second.id } });

  const tooMany = await FX.reserve(c.c1, deal.id, 2); // 1 PAYMENT_PENDING + 1 CONFIRMED + 2 > 3
  assert.equal(tooMany.status, 409);
  assert.equal(tooMany.body.error.code, 'LIMIT_REACHED');
  assert.deepEqual(tooMany.body.error.details[0], { limit: 3, already_reserved: 2, requested: 2 });
  assert.equal((await FX.getDeal(deal.id)).available_stock, 18, 'the refused request must not have taken any stock');

  const third = await FX.reserve(c.c1, deal.id, 1);
  assert.equal(third.status, 201);
  assert.equal((await FX.reserve(c.c1, deal.id, 1)).body.error.code, 'LIMIT_REACHED');

  assert.equal((await api('POST', `/reservations/${third.body.reservation.id}/cancel`, { cookie: c.c1 })).status, 200);
  assert.equal((await FX.reserve(c.c1, deal.id, 1)).status, 201, 'a cancelled hold no longer counts');

  const alone = await FX.reserve(c.c2, deal.id, 4); // a single request above the limit
  assert.equal(alone.body.error.code, 'LIMIT_REACHED');
});

test('stock: INSUFFICIENT_STOCK, then SOLD_OUT; a cancel brings the deal back to LIVE', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 3, per_customer_limit: 3 });

  const a = await FX.reserve(c.c1, deal.id, 2);
  assert.equal(a.status, 201);

  const tooBig = await FX.reserve(c.c2, deal.id, 2);
  assert.equal(tooBig.status, 409);
  assert.equal(tooBig.body.error.code, 'INSUFFICIENT_STOCK');
  assert.equal(tooBig.body.error.details[0].available, 1);

  const b = await FX.reserve(c.c2, deal.id, 1);
  assert.equal(b.status, 201);
  let row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock, row.status], [0, 3, 'SOLD_OUT']);

  const soldOut = await FX.reserve(c.c1, deal.id, 1);
  assert.equal(soldOut.status, 409);
  assert.equal(soldOut.body.error.code, 'SOLD_OUT');

  // wrong owner / wrong role cannot cancel customer 1's hold
  const aId = a.body.reservation.id;
  assert.equal((await api('POST', `/reservations/${aId}/cancel`, { cookie: c.c2 })).status, 404);
  assert.equal((await api('POST', `/reservations/${aId}/cancel`, { cookie: c.admin })).status, 403);
  assert.equal((await api('POST', `/reservations/${aId}/cancel`, { cookie: c.manager })).status, 403);
  assert.equal((await api('POST', `/reservations/${aId}/cancel`)).status, 401);

  const cancelled = await api('POST', `/reservations/${aId}/cancel`, { cookie: c.c1 });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.reservation.status, 'CANCELLED');
  row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock, row.status], [2, 1, 'LIVE'], 'SOLD_OUT -> LIVE after a release');

  const again = await api('POST', `/reservations/${aId}/cancel`, { cookie: c.c1 });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'INVALID_STATE');

  const entries = await select('SELECT entry_type, delta_available, delta_held, delta_sold, actor_type FROM ledger_entries WHERE reservation_id = :id ORDER BY id', { id: aId });
  assert.deepEqual(entries.map((e) => e.entry_type), ['reserve', 'release']);
  assert.deepEqual(entries[1], { entry_type: 'release', delta_available: 2, delta_held: -2, delta_sold: 0, actor_type: 'user' });

  await FX.assertBalanced(c.admin, deal.id);
});

test('cancel: unknown reservation is 404; a confirmed or pending reservation cannot be cancelled', async () => {
  const deal = await FX.createLiveDeal(c.manager);
  assert.equal((await api('POST', '/reservations/2000000000/cancel', { cookie: c.c1 })).status, 404);

  const r = (await FX.reserve(c.c1, deal.id, 1)).body.reservation;
  await sequelize.query("UPDATE reservations SET status = 'PAYMENT_PENDING' WHERE id = :id", { replacements: { id: r.id } });
  const pending = await api('POST', `/reservations/${r.id}/cancel`, { cookie: c.c1 });
  assert.equal(pending.status, 409);
  assert.equal(pending.body.error.code, 'INVALID_STATE');
  assert.equal((await FX.getDeal(deal.id)).held_stock, 1, 'nothing was released');
});

// ------------------------------------------------------------------ idempotency
test('idempotency: the same key + same request returns the ORIGINAL reservation and creates nothing new', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10 });
  const key = FX.nextKey('same');

  const first = await FX.reserve(c.c1, deal.id, 2, key);
  const second = await FX.reserve(c.c1, deal.id, 2, key);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(first.headers.get('idempotent-replayed'), null);
  assert.equal(second.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(second.body, first.body);

  const [{ n }] = await select('SELECT count(*)::int AS n FROM reservations WHERE deal_id = :id', { id: deal.id });
  assert.equal(n, 1);
  const [{ l }] = await select('SELECT count(*)::int AS l FROM ledger_entries WHERE deal_id = :id', { id: deal.id });
  assert.equal(l, 1);
  assert.equal((await FX.getDeal(deal.id)).available_stock, 8, 'stock was taken once, not twice');
});

test('idempotency: the same key with a DIFFERENT request is a 409 conflict and changes nothing', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10 });
  const other = await FX.createLiveDeal(c.manager, { total_stock: 10 });
  const key = FX.nextKey('conflict');
  assert.equal((await FX.reserve(c.c1, deal.id, 1, key)).status, 201);

  const differentQuantity = await FX.reserve(c.c1, deal.id, 2, key);
  assert.equal(differentQuantity.status, 409);
  assert.equal(differentQuantity.body.error.code, 'IDEMPOTENCY_CONFLICT');

  const differentDeal = await FX.reserve(c.c1, other.id, 1, key);
  assert.equal(differentDeal.status, 409);
  assert.equal(differentDeal.body.error.code, 'IDEMPOTENCY_CONFLICT');

  assert.equal((await FX.getDeal(deal.id)).available_stock, 9);
  assert.equal((await FX.getDeal(other.id)).available_stock, 10);
});

test('idempotency: keys belong to a user (another customer can use the same text); failed attempts are not remembered', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 1, per_customer_limit: 1 });
  const shared = FX.nextKey('shared');

  const mine = await FX.reserve(c.c1, deal.id, 1, shared);
  assert.equal(mine.status, 201);

  const failed = await FX.reserve(c.c2, deal.id, 1, shared); // same key text, different user, sold out
  assert.equal(failed.status, 409);
  assert.equal(failed.body.error.code, 'SOLD_OUT');

  assert.equal((await api('POST', `/reservations/${mine.body.reservation.id}/cancel`, { cookie: c.c1 })).status, 200);

  const retry = await FX.reserve(c.c2, deal.id, 1, shared); // the failed attempt left no trace, so this runs fresh
  assert.equal(retry.status, 201);
  assert.notEqual(retry.body.reservation.id, mine.body.reservation.id);
});

// ------------------------------------------------------------------ read: history, scoping
test('get: status history, role scoping, 404 for other people\'s reservations', async () => {
  const deal = await FX.createLiveDeal(c.manager);
  const r = (await FX.reserve(c.c1, deal.id, 1)).body.reservation;
  await api('POST', `/reservations/${r.id}/cancel`, { cookie: c.c1 });

  const own = await api('GET', `/reservations/${r.id}`, { cookie: c.c1 });
  assert.equal(own.status, 200);
  assert.equal(own.body.reservation.status, 'CANCELLED');
  assert.deepEqual(own.body.reservation.events.map((e) => [e.from_status, e.to_status]), [[null, 'ACTIVE_HOLD'], ['ACTIVE_HOLD', 'CANCELLED']]);
  assert.equal(own.body.reservation.events[1].reason, 'Cancelled by customer');
  assert.equal(own.body.reservation.deal.id, deal.id);
  assert.equal(own.body.reservation.user, undefined, 'customers do not get the user block');
  assert.ok(!Number.isNaN(Date.parse(own.body.server_time)));

  assert.equal((await api('GET', `/reservations/${r.id}`, { cookie: c.c2 })).status, 404);
  assert.equal((await api('GET', `/reservations/${r.id}`, { cookie: c.otherManager })).status, 404);
  const asManager = await api('GET', `/reservations/${r.id}`, { cookie: c.manager });
  assert.equal(asManager.status, 200);
  assert.equal(asManager.body.reservation.user.id, c.c1Id);
  assert.equal((await api('GET', `/reservations/${r.id}`, { cookie: c.admin })).status, 200);
  assert.equal((await api('GET', `/reservations/${r.id}`)).status, 401);
  assert.equal((await api('GET', '/reservations/abc', { cookie: c.c1 })).status, 400);
  assert.equal((await api('GET', '/reservations/2000000000', { cookie: c.c1 })).status, 404);
});

test('list: each role sees only its own slice; filters and validation work', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10 });
  const mine = (await FX.reserve(c.c1, deal.id, 1)).body.reservation;
  const theirs = (await FX.reserve(c.c2, deal.id, 1)).body.reservation;
  const idsFor = async (cookie, query = '') => {
    const res = await api('GET', `/reservations?deal_id=${deal.id}${query}`, { cookie });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.data.map((x) => x.id).sort((a, b) => a - b);
  };

  assert.deepEqual(await idsFor(c.c1), [mine.id]);
  assert.deepEqual(await idsFor(c.c2), [theirs.id]);
  assert.deepEqual(await idsFor(c.manager), [mine.id, theirs.id].sort((a, b) => a - b));
  assert.deepEqual(await idsFor(c.otherManager), [], 'another manager sees nothing of this deal');
  assert.deepEqual(await idsFor(c.admin), [mine.id, theirs.id].sort((a, b) => a - b));

  await api('POST', `/reservations/${mine.id}/cancel`, { cookie: c.c1 });
  assert.deepEqual(await idsFor(c.c1, '&status=CANCELLED'), [mine.id]);
  assert.deepEqual(await idsFor(c.c1, '&status=ACTIVE_HOLD'), []);

  const staff = await api('GET', `/reservations?deal_id=${deal.id}`, { cookie: c.manager });
  assert.ok(staff.body.data.every((x) => x.user && x.user.email && x.deal.title));
  assert.equal((await api('GET', '/reservations?page_size=1000', { cookie: c.c1 })).status, 400);
  assert.equal((await api('GET', '/reservations?status=NOPE', { cookie: c.c1 })).status, 400);
  assert.equal((await api('GET', '/reservations')).status, 401);
});

// ------------------------------------------------------------------ ledger + reconciliation
test('ledger: access rules and shape', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10 });
  const r = (await FX.reserve(c.c1, deal.id, 2)).body.reservation;
  await api('POST', `/reservations/${r.id}/cancel`, { cookie: c.c1 });

  const asAdmin = await api('GET', `/deals/${deal.id}/ledger`, { cookie: c.admin });
  assert.equal(asAdmin.status, 200);
  assert.deepEqual(asAdmin.body.data.map((e) => e.entry_type), ['release', 'reserve'], 'newest first');
  assert.equal(asAdmin.body.total, 2);
  assert.equal(asAdmin.body.data[1].actor.email, customerAccount(1).email);
  assert.equal(asAdmin.body.reconciliation.balanced, true);

  assert.equal((await api('GET', `/deals/${deal.id}/ledger`, { cookie: c.manager })).status, 200);
  assert.equal((await api('GET', `/deals/${deal.id}/ledger`, { cookie: c.otherManager })).status, 403);
  assert.equal((await api('GET', `/deals/${deal.id}/ledger`, { cookie: c.c1 })).status, 403);
  assert.equal((await api('GET', `/deals/${deal.id}/ledger`)).status, 401);
  assert.equal((await api('GET', '/deals/2000000000/ledger', { cookie: c.admin })).status, 404);

  const paged = await api('GET', `/deals/${deal.id}/ledger?page_size=1&page=2`, { cookie: c.admin });
  assert.equal(paged.body.data.length, 1);
  assert.equal(paged.body.data[0].entry_type, 'reserve');
  const filtered = await api('GET', `/deals/${deal.id}/ledger?entry_type=release`, { cookie: c.admin });
  assert.equal(filtered.body.data.length, 1);
  assert.equal((await api('GET', `/deals/${deal.id}/ledger?entry_type=bogus`, { cookie: c.admin })).status, 400);
});

test('reconciliation: balances after normal activity, detects tampering, balances again once repaired', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10 });
  await FX.reserve(c.c1, deal.id, 2);
  await FX.reserve(c.c2, deal.id, 1);
  await FX.assertBalanced(c.admin, deal.id);

  const ok = await api('GET', `/reports/reconciliation?deal_id=${deal.id}`, { cookie: c.admin });
  assert.deepEqual(
    [ok.body.data[0].counters.available, ok.body.data[0].counters.held, ok.body.data[0].ledger.available, ok.body.data[0].ledger.held, ok.body.data[0].reservations.held],
    [7, 3, 7, 3, 3],
  );

  // someone moves a unit "by hand" with no ledger entry and no reservation
  await sequelize.query('UPDATE deals SET available_stock = available_stock - 1, held_stock = held_stock + 1 WHERE id = :id', { replacements: { id: deal.id } });
  const bad = await api('GET', `/reports/reconciliation?deal_id=${deal.id}`, { cookie: c.admin });
  assert.equal(bad.body.balanced, false);
  assert.equal(bad.body.unbalanced_count, 1);
  assert.equal(bad.body.data[0].balanced, false);
  const checks = bad.body.data[0].differences.map((d) => d.check);
  assert.ok(checks.includes('available_vs_ledger') && checks.includes('held_vs_ledger') && checks.includes('held_vs_reservations'));

  await sequelize.query('UPDATE deals SET available_stock = available_stock + 1, held_stock = held_stock - 1 WHERE id = :id', { replacements: { id: deal.id } });
  await FX.assertBalanced(c.admin, deal.id);
});

test('reconciliation: access rules and scoping', async () => {
  const deal = await FX.createLiveDeal(c.manager);
  assert.equal((await api('GET', '/reports/reconciliation', { cookie: c.c1 })).status, 403);
  assert.equal((await api('GET', '/reports/reconciliation')).status, 401);
  assert.equal((await api('GET', '/reports/reconciliation?deal_id=0', { cookie: c.admin })).status, 400);

  const ownerView = await api('GET', `/reports/reconciliation?deal_id=${deal.id}`, { cookie: c.manager });
  assert.equal(ownerView.status, 200);
  assert.equal(ownerView.body.data.length, 1);

  const otherView = await api('GET', `/reports/reconciliation?deal_id=${deal.id}`, { cookie: c.otherManager });
  assert.equal(otherView.status, 200);
  assert.equal(otherView.body.data.length, 0, 'a manager only sees their own deals');
  assert.equal(otherView.body.total_deals, 0);

  const all = await api('GET', '/reports/reconciliation?page_size=100', { cookie: c.admin });
  assert.ok(all.body.total_deals >= 3, 'admin sees every deal, including the seeded ones');
});

// ------------------------------------------------------------------ docs
test('docs: reservation, ledger and reconciliation endpoints are in the OpenAPI spec', async () => {
  const spec = await api('GET', '/openapi.json');
  for (const path of ['/deals/{id}/reservations', '/reservations', '/reservations/{id}', '/reservations/{id}/cancel', '/deals/{id}/ledger', '/reports/reconciliation']) {
    assert.ok(spec.body.paths[path], `${path} is missing from the OpenAPI spec`);
  }
  const reserveParams = spec.body.paths['/deals/{id}/reservations'].post.parameters.map((p) => p.name);
  assert.ok(reserveParams.includes('Idempotency-Key'));
});