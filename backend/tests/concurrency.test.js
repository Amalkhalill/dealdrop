'use strict';

// Phase 5 test: the guarantees under PARALLEL load. Real HTTP, real PostgreSQL, the 50 seeded
// customers. Test deals are titled "CTEST-DEAL ..." and removed at the end.
//
// The real worker container also sweeps hold expiry every 5 seconds, so the expiry tests assert
// END states (it does not matter whether the container or the test ran the sweep first).

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/db/sequelize');
const { expireDueHolds } = require('../src/services/reservationService');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');

const FX = createFixtures('CTEST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const c = {};
const customers = []; // 50 logged-in cookies

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  const cookies = await Promise.all(Array.from({ length: 50 }, (_, i) => loginAs(customerAccount(i + 1))));
  customers.push(...cookies);
});

after(async () => {
  await FX.cleanup();
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

const countBy = (items, fn) => items.reduce((acc, item) => { const k = fn(item); acc[k] = (acc[k] || 0) + 1; return acc; }, {});

// ------------------------------------------------------------------ no overselling
test('NO OVERSELLING: 50 customers each ask for 2 units of a 10-unit deal at the same moment -> exactly 5 win', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10, per_customer_limit: 2 });
  const results = await Promise.all(customers.map((cookie) => FX.reserve(cookie, deal.id, 2)));

  const winners = results.filter((r) => r.status === 201);
  const losers = results.filter((r) => r.status !== 201);
  assert.equal(winners.length, 5, `statuses: ${JSON.stringify(countBy(results, (r) => r.status))}`);
  assert.ok(losers.every((r) => r.status === 409 && ['SOLD_OUT', 'INSUFFICIENT_STOCK'].includes(r.body.error.code)),
    `unexpected failures: ${JSON.stringify(countBy(losers, (r) => `${r.status} ${r.body && r.body.error && r.body.error.code}`))}`);

  const row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock, row.sold_stock, row.status], [0, 10, 0, 'SOLD_OUT']);
  const [{ n, q }] = await select("SELECT count(*)::int AS n, COALESCE(SUM(quantity),0)::int AS q FROM reservations WHERE deal_id = :id AND status = 'ACTIVE_HOLD'", { id: deal.id });
  assert.deepEqual([n, q], [5, 10]);
  const [{ l }] = await select("SELECT count(*)::int AS l FROM ledger_entries WHERE deal_id = :id AND entry_type = 'reserve'", { id: deal.id });
  assert.equal(l, 5);
  await FX.assertBalanced(c.admin, deal.id);
});

test('NO LIMIT BREACH + NO OVERSELLING: 200 parallel requests (50 customers x 4, 1 unit each) for 50 units, limit 2', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 50, per_customer_limit: 2 });
  const jobs = [];
  customers.forEach((cookie, i) => {
    for (let n = 0; n < 4; n += 1) jobs.push(FX.reserve(cookie, deal.id, 1).then((res) => ({ i, res })));
  });
  const out = await Promise.all(jobs);

  const wins = out.filter((o) => o.res.status === 201);
  assert.equal(wins.length, 50, `statuses: ${JSON.stringify(countBy(out, (o) => o.res.status))}`);
  const failureCodes = countBy(out.filter((o) => o.res.status !== 201), (o) => `${o.res.status} ${o.res.body.error.code}`);
  for (const key of Object.keys(failureCodes)) assert.ok(['409 LIMIT_REACHED', '409 SOLD_OUT'].includes(key), `unexpected failure ${key}`);

  const perCustomer = await select('SELECT user_id, SUM(quantity)::int AS s FROM reservations WHERE deal_id = :id GROUP BY user_id', { id: deal.id });
  assert.ok(perCustomer.every((r) => r.s <= 2), 'a customer exceeded the limit of 2');
  assert.equal(perCustomer.reduce((sum, r) => sum + r.s, 0), 50);

  const row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock, row.status], [0, 50, 'SOLD_OUT']);
  await FX.assertBalanced(c.admin, deal.id);
});

test('LIMIT: one customer fires 6 parallel requests (different keys) with a limit of 2 -> exactly 2 succeed', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 20, per_customer_limit: 2 });
  const results = await Promise.all(Array.from({ length: 6 }, () => FX.reserve(customers[0], deal.id, 1)));
  assert.equal(results.filter((r) => r.status === 201).length, 2);
  assert.ok(results.filter((r) => r.status !== 201).every((r) => r.body.error.code === 'LIMIT_REACHED'));
  const row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock], [18, 2]);
  await FX.assertBalanced(c.admin, deal.id);
});

test('IDEMPOTENCY: 20 parallel copies of the SAME request create exactly one reservation', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10, per_customer_limit: 2 });
  const key = FX.nextKey('dup');
  const results = await Promise.all(Array.from({ length: 20 }, () => FX.reserve(customers[1], deal.id, 1, key)));

  assert.ok(results.every((r) => r.status === 201), JSON.stringify(countBy(results, (r) => r.status)));
  const ids = new Set(results.map((r) => r.body.reservation.id));
  assert.equal(ids.size, 1, 'all 20 answers must describe the same reservation');
  assert.equal(results.filter((r) => r.headers.get('idempotent-replayed') === 'true').length, 19);

  const [{ n }] = await select('SELECT count(*)::int AS n FROM reservations WHERE deal_id = :id', { id: deal.id });
  assert.equal(n, 1);
  const [{ l }] = await select('SELECT count(*)::int AS l FROM ledger_entries WHERE deal_id = :id', { id: deal.id });
  assert.equal(l, 1);
  assert.equal((await FX.getDeal(deal.id)).available_stock, 9);
  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ expiry
test('EXPIRY: an expired hold is released, a sold-out deal goes LIVE again, a payment-pending or fresh hold is left alone', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 3, per_customer_limit: 3 });
  const expiring = (await FX.reserve(customers[2], deal.id, 2)).body.reservation;
  const pending = (await FX.reserve(customers[3], deal.id, 1)).body.reservation;
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');

  await sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: expiring.id } });
  await sequelize.query("UPDATE reservations SET status = 'PAYMENT_PENDING', expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: pending.id } });

  await expireDueHolds();
  await expireDueHolds(); // a second run must change nothing

  assert.equal((await FX.getReservation(expiring.id)).status, 'EXPIRED');
  assert.equal((await FX.getReservation(pending.id)).status, 'PAYMENT_PENDING', 'the sweep never touches a payment in flight');
  const row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock, row.status], [2, 1, 'LIVE'], 'SOLD_OUT -> LIVE after the release');

  const events = await select('SELECT from_status, to_status, reason FROM reservation_events WHERE reservation_id = :id ORDER BY id', { id: expiring.id });
  assert.deepEqual(events[events.length - 1], { from_status: 'ACTIVE_HOLD', to_status: 'EXPIRED', reason: 'Hold expired' });
  const entries = await select('SELECT entry_type, delta_available, delta_held, delta_sold, actor_id, actor_type FROM ledger_entries WHERE reservation_id = :id ORDER BY id', { id: expiring.id });
  assert.equal(entries.length, 2, 'one reserve + exactly ONE expire entry, however often the sweep ran');
  assert.deepEqual(entries[1], { entry_type: 'expire', delta_available: 2, delta_held: -2, delta_sold: 0, actor_id: null, actor_type: 'system' });

  const fresh = (await FX.reserve(customers[4], deal.id, 1)).body.reservation;
  await expireDueHolds();
  assert.equal((await FX.getReservation(fresh.id)).status, 'ACTIVE_HOLD', 'a hold that is not due yet stays');
});

test('EXPIRY on an ENDED deal still returns the units to stock (the deal stays ENDED)', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 5, per_customer_limit: 5 });
  const r = (await FX.reserve(customers[5], deal.id, 2)).body.reservation;
  assert.equal((await api('POST', `/deals/${deal.id}/end`, { cookie: c.manager })).status, 200);
  await sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: r.id } });
  await expireDueHolds();

  assert.equal((await FX.getReservation(r.id)).status, 'EXPIRED');
  const row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock, row.status], [5, 0, 'ENDED']);
  await FX.assertBalanced(c.admin, deal.id);
});

test('RACE: cancel and expiry at the same instant (10 rounds) -> exactly one wins and the units are released exactly once', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 20, per_customer_limit: 20 });
  for (let round = 1; round <= 10; round += 1) {
    const r = (await FX.reserve(customers[6], deal.id, 1)).body.reservation;
    await sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: r.id } });

    const [cancel] = await Promise.all([
      api('POST', `/reservations/${r.id}/cancel`, { cookie: customers[6] }),
      expireDueHolds(),
    ]);
    assert.ok([200, 409].includes(cancel.status), `round ${round}: cancel answered ${cancel.status}`);
    if (cancel.status === 409) assert.equal(cancel.body.error.code, 'INVALID_STATE');

    const after = await FX.getReservation(r.id);
    assert.ok(['CANCELLED', 'EXPIRED'].includes(after.status), `round ${round}: ${after.status}`);
    const ledger = await select('SELECT entry_type FROM ledger_entries WHERE reservation_id = :id ORDER BY id', { id: r.id });
    assert.equal(ledger.length, 2, `round ${round}: reserve + exactly one release/expire`);
    assert.ok(['release', 'expire'].includes(ledger[1].entry_type));
  }
  const row = await FX.getDeal(deal.id);
  assert.deepEqual([row.available_stock, row.held_stock], [20, 0], 'every unit came back exactly once');
  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ everything still adds up
test('RECONCILIATION: every deal created by these tests balances against its ledger', async () => {
  const res = await api('GET', '/reports/reconciliation?page_size=100', { cookie: c.admin });
  assert.equal(res.status, 200);
  const mine = res.body.data.filter((d) => d.title.startsWith('CTEST-DEAL'));
  assert.ok(mine.length >= 7, `expected the test deals in the report, found ${mine.length}`);
  for (const d of mine) assert.deepEqual(d.differences, [], `${d.title} does not reconcile`);
});
