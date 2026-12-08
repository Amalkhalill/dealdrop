'use strict';

// Batch 15 test: in-app notifications for the waitlist, over real HTTP and a real PostgreSQL.
// Test deals are titled "NTEST-DEAL ...".

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');
const { expireDueHolds } = require('../src/services/reservationService');
const { runDealTransitions } = require('../src/worker/jobs/dealTransitions');

const FX = createFixtures('NTEST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const c = {};

const join = (cookie, dealId) => api('POST', `/deals/${dealId}/waitlist`, { cookie, headers: { 'Idempotency-Key': FX.nextKey('w') } });
const cancel = (cookie, id) => api('POST', `/reservations/${id}/cancel`, { cookie });
const inbox = (cookie, query = '') => api('GET', `/notifications${query}`, { cookie });
const mineFor = async (cookie, dealId) => (await inbox(cookie)).body.data.filter((n) => n.deal_id === dealId);
const expireNow = (id) => sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id } });
const holdOf = async (dealId, n) => (await select(
  "SELECT r.* FROM reservations r JOIN users u ON u.id = r.user_id WHERE r.deal_id = :dealId AND u.email = :e AND r.status = 'ACTIVE_HOLD' ORDER BY r.id LIMIT 1",
  { dealId, e: customerAccount(n).email }))[0];
const offerOf = async (dealId, n) => (await select(
  "SELECT r.* FROM reservations r JOIN users u ON u.id = r.user_id WHERE r.deal_id = :dealId AND u.email = :e AND r.status = 'OFFERED' LIMIT 1",
  { dealId, e: customerAccount(n).email }))[0];

async function soldOutDeal() {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 2, per_customer_limit: 2 });
  assert.equal((await FX.reserve(c[1], deal.id, 1)).status, 201);
  assert.equal((await FX.reserve(c[2], deal.id, 1)).status, 201);
  return deal;
}

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  for (let n = 1; n <= 6; n += 1) c[n] = await loginAs(customerAccount(n)); // eslint-disable-line no-await-in-loop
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

test('an offer notifies ONLY the customer who received it, with the offered reservation and the deal title', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);

  const mine = await mineFor(c[3], deal.id);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].kind, 'OFFER_RECEIVED');
  assert.equal(mine[0].reservation_id, (await offerOf(deal.id, 3)).id);
  assert.equal(mine[0].read_at, null);
  assert.ok(mine[0].body.includes(deal.title), 'the message names the deal');
  assert.match(mine[0].body, /within 5 minutes/);

  assert.equal((await mineFor(c[4], deal.id)).length, 0, 'the customer still waiting gets nothing');
  assert.equal((await mineFor(c[1], deal.id)).length, 0, 'the customer who cancelled gets nothing');
  assert.equal((await mineFor(c[5], deal.id)).length, 0);
});

test('unread count, mark one as read (replay-safe), mark all as read', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);

  const before = await inbox(c[3]);
  const note = before.body.data.find((n) => n.deal_id === deal.id);
  assert.ok(before.body.unread_count >= 1);

  const first = await api('POST', `/notifications/${note.id}/read`, { cookie: c[3] });
  assert.equal(first.status, 200);
  assert.ok(first.body.notification.read_at);
  const second = await api('POST', `/notifications/${note.id}/read`, { cookie: c[3] });
  assert.equal(second.status, 200);
  assert.equal(second.body.notification.read_at, first.body.notification.read_at, 'read twice = the same read time');
  assert.equal(second.body.unread_count, first.body.unread_count);

  const unreadOnly = await inbox(c[3], '?unread=true');
  assert.ok(unreadOnly.body.data.every((n) => n.read_at === null));
  assert.ok(!unreadOnly.body.data.some((n) => n.id === note.id));

  const all = await api('POST', '/notifications/read-all', { cookie: c[3] });
  assert.equal(all.status, 200);
  assert.equal(all.body.unread_count, 0);
  assert.equal((await inbox(c[3])).body.unread_count, 0);
});

test('privacy: nobody can read or mark someone else\'s notification (404), and every call needs a login (401)', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  const note = (await mineFor(c[3], deal.id))[0];

  assert.equal((await api('POST', `/notifications/${note.id}/read`, { cookie: c[5] })).status, 404);
  assert.equal((await api('POST', `/notifications/${note.id}/read`, { cookie: c.manager })).status, 404);
  assert.equal((await mineFor(c[3], deal.id))[0].read_at, null, 'someone else\'s attempts changed nothing');
  assert.deepEqual((await inbox(c.manager)).body.data.filter((n) => n.deal_id === deal.id), []);

  assert.equal((await api('GET', '/notifications')).status, 401);
  assert.equal((await api('POST', '/notifications/read-all')).status, 401);
  assert.equal((await api('POST', `/notifications/${note.id}/read`)).status, 401);
});

test('validation: bad limit, bad id and bad flags are 400', async () => {
  assert.equal((await inbox(c[3], '?limit=0')).status, 400);
  assert.equal((await inbox(c[3], '?limit=500')).status, 400);
  assert.equal((await inbox(c[3], '?unread=maybe')).status, 400);
  assert.equal((await api('POST', '/notifications/abc/read', { cookie: c[3] })).status, 400);
});

test('paging: before_id returns only older notifications', async () => {
  const all = (await inbox(c[3], '?limit=50')).body.data;
  assert.ok(all.length >= 2, 'earlier tests created several notifications for customer 3');
  const ids = all.map((n) => n.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => b - a), 'newest first');
  const older = (await inbox(c[3], `?before_id=${ids[0]}&limit=50`)).body.data;
  assert.deepEqual(older.map((n) => n.id), ids.slice(1));
});

test('a missed offer tells the customer it expired, and the next customer in line is told they have an offer', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  await expireNow((await offerOf(deal.id, 3)).id);
  await expireDueHolds();

  assert.deepEqual((await mineFor(c[3], deal.id)).map((n) => n.kind).sort(), ['OFFER_EXPIRED', 'OFFER_RECEIVED']);
  const next = await mineFor(c[4], deal.id);
  assert.deepEqual(next.map((n) => n.kind), ['OFFER_RECEIVED']);
  assert.equal(next[0].reservation_id, (await offerOf(deal.id, 4)).id);
});

test('declining an offer does not send an "expired" message (the customer chose it)', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  const offer = await offerOf(deal.id, 3);
  const res = await api('POST', `/reservations/${offer.id}/decline-offer`, { cookie: c[3], headers: { 'Idempotency-Key': FX.nextKey('d') } });
  assert.equal(res.status, 200);
  assert.deepEqual((await mineFor(c[3], deal.id)).map((n) => n.kind), ['OFFER_RECEIVED']);
});

test('when a deal ends, customers still waiting are told the waitlist closed', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: deal.id } });
  await runDealTransitions();
  const mine = await mineFor(c[3], deal.id);
  assert.deepEqual(mine.map((n) => n.kind), ['WAITLIST_CLOSED']);
  assert.ok(mine[0].body.includes(deal.title));
  await runDealTransitions();
  assert.equal((await mineFor(c[3], deal.id)).length, 1, 'a second sweep does not send it again');
});

test('database: only the known kinds are accepted and an unknown user is refused', async () => {
  const [u] = await select('SELECT id FROM users WHERE email = :e', { e: customerAccount(3).email });
  await assert.rejects(sequelize.query("INSERT INTO notifications (user_id, kind, title, body) VALUES (:u, 'BOGUS', 't', 'b')", { replacements: { u: u.id } }), /notifications_kind_valid/);
  await assert.rejects(sequelize.query("INSERT INTO notifications (user_id, kind, title, body) VALUES (0, 'OFFER_EXPIRED', 't', 'b')"), /foreign key/);
});
