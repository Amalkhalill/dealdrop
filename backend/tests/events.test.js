'use strict';

// Batch 16 test: the real-time stream (SSE) over real HTTP and a real PostgreSQL.
// Short timings so the heartbeat / session re-check can be tested quickly.
process.env.SSE_HEARTBEAT_MS = '200';
process.env.SSE_COALESCE_MS = '50';
process.env.SSE_MAX_PER_USER = '3';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');
const { openStream, sleep } = require('./helpers/sse');

const FX = createFixtures('ETEST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const c = {};
const open = [];
const stream = async (cookie, opts) => { const s = await openStream(cookie, opts); open.push(s); return s; };
const join = (cookie, dealId) => api('POST', `/deals/${dealId}/waitlist`, { cookie, headers: { 'Idempotency-Key': FX.nextKey('w') } });
const cancel = (cookie, id) => api('POST', `/reservations/${id}/cancel`, { cookie });
const holdOf = async (dealId, n) => (await select(
  "SELECT r.* FROM reservations r JOIN users u ON u.id = r.user_id WHERE r.deal_id = :dealId AND u.email = :e AND r.status = 'ACTIVE_HOLD' ORDER BY r.id LIMIT 1",
  { dealId, e: customerAccount(n).email }))[0];
// createLiveDeal changes the deal several times in a row; the merged "newest state" event can arrive up to
// SSE_COALESCE_MS later. Wait for it to pass, so a viewer that connects afterwards only sees NEW changes.
const settle = () => sleep(250);
const SSE_USER = `sse-${Date.now()}@dealdrop.test`;

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  for (let n = 1; n <= 8; n += 1) c[n] = await loginAs(customerAccount(n)); // eslint-disable-line no-await-in-loop
});

after(async () => {
  await Promise.all(open.map((s) => (s.close ? s.close() : null)));
  await FX.cleanup();
  await sequelize.query('DELETE FROM users WHERE email = :e', { replacements: { e: SSE_USER } }); // sessions cascade
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

test('the stream needs a login (401) and a logged-in user gets an event-stream with a ready event', async () => {
  assert.equal((await stream(null)).status, 401);
  assert.equal((await stream('dd_session=not-a-real-session')).status, 401);
  const s = await stream(c[1]);
  assert.equal(s.status, 200);
  assert.match(s.headers.get('content-type'), /^text\/event-stream/);
  assert.match(s.headers.get('cache-control'), /no-cache/);
  const ready = await s.waitFor((e) => e.event === 'ready');
  assert.ok(ready.data.user_id > 0);
  await s.close();
});

test('a reservation by someone else is pushed to every viewer as a deal event with the new stock', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 5, per_customer_limit: 2 });
  const viewer = await stream(c[1]);
  await viewer.waitFor((e) => e.event === 'ready');
  assert.equal((await FX.reserve(c[2], deal.id, 2)).status, 201);

  const ev = await viewer.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.available_stock === 3);
  assert.equal(ev.data.status, 'LIVE');
  assert.equal(ev.data.held_stock, 2);
  assert.equal(ev.data.total_stock, 5);
  await viewer.close();
});

test('selling the last unit pushes SOLD_OUT; a cancel pushes LIVE again', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 1, per_customer_limit: 1 });
  const viewer = await stream(c[1]);
  const res = await FX.reserve(c[2], deal.id, 1);
  await viewer.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.status === 'SOLD_OUT');
  await sleep(80);
  assert.equal((await cancel(c[2], res.body.reservation.id)).status, 200);
  await viewer.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.status === 'LIVE' && e.data.available_stock === 1);
  await viewer.close();
});

test('private events: the owner gets them, other customers do not', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 5, per_customer_limit: 2 });
  const owner = await stream(c[3]);
  const bystander = await stream(c[4]);
  const res = await FX.reserve(c[3], deal.id, 1);
  const rid = res.body.reservation.id;

  const mine = await owner.waitFor((e) => e.event === 'user' && e.data.type === 'reservation' && e.data.id === rid);
  assert.equal(mine.data.status, 'ACTIVE_HOLD');
  assert.equal(mine.data.deal_id, deal.id);
  assert.equal('user_id' in mine.data, false, 'the user id is not sent to the browser');

  await bystander.waitFor((e) => e.event === 'deal' && e.data.id === deal.id); // proof the bystander stream works
  await sleep(300);
  assert.deepEqual(bystander.of('user'), [], 'a different customer receives no private event');
  await owner.close(); await bystander.close();
});

test('waitlist offer: the waiting customer is pushed the offer, notification and waitlist change; others are not', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 2, per_customer_limit: 2 });
  await FX.reserve(c[1], deal.id, 1);
  await FX.reserve(c[2], deal.id, 1);
  assert.equal((await join(c[5], deal.id)).status, 201);
  const waiter = await stream(c[5]);
  const other = await stream(c[6]);

  assert.equal((await cancel(c[1], (await holdOf(deal.id, 1)).id)).status, 200);
  const note = await waiter.waitFor((e) => e.event === 'user' && e.data.type === 'notification');
  assert.equal(note.data.kind, 'OFFER_RECEIVED');
  await waiter.waitFor((e) => e.event === 'user' && e.data.type === 'reservation' && e.data.status === 'OFFERED');
  await waiter.waitFor((e) => e.event === 'user' && e.data.type === 'waitlist' && e.data.status === 'OFFERED');
  await sleep(300);
  assert.deepEqual(other.of('user'), []);
  await waiter.close(); await other.close();
});

test('drafts are never announced; scheduling one announces it; sending it back to draft only says "gone"', async () => {
  const viewer = await stream(c[1]);
  await viewer.waitFor((e) => e.event === 'ready');
  const draft = await FX.createDraftDeal(c.manager, { total_stock: 7 });
  await sleep(300);
  assert.equal(viewer.of('deal').some((d) => d.id === draft.id), false, 'a new draft is invisible');

  assert.equal((await api('POST', `/deals/${draft.id}/schedule`, { cookie: c.manager })).status, 200);
  const shown = await viewer.waitFor((e) => e.event === 'deal' && e.data.id === draft.id && e.data.status === 'SCHEDULED');
  assert.equal(shown.data.total_stock, 7);

  assert.equal((await api('POST', `/deals/${draft.id}/unschedule`, { cookie: c.manager })).status, 200);
  const gone = await viewer.waitFor((e) => e.event === 'deal' && e.data.id === draft.id && e.data.status === 'DRAFT');
  assert.deepEqual(Object.keys(gone.data).sort(), ['id', 'status'], 'a draft reveals nothing but its id');
  await viewer.close();
});

test('a change that is rolled back announces nothing (NOTIFY is sent only on COMMIT)', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 5, per_customer_limit: 2 });
  await settle();
  const viewer = await stream(c[1]);
  await viewer.waitFor((e) => e.event === 'ready');
  await assert.rejects(sequelize.transaction(async (transaction) => {
    await sequelize.query('UPDATE deals SET available_stock = available_stock - 1, held_stock = held_stock + 1 WHERE id = :id', { replacements: { id: deal.id }, transaction });
    throw new Error('abort on purpose');
  }), /abort on purpose/);
  await sleep(300);
  assert.equal(viewer.of('deal').some((d) => d.id === deal.id), false);
  await viewer.close();
});

test('a change made outside the API (here: plain SQL, like the worker) is announced too', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 5, per_customer_limit: 2 });
  const viewer = await stream(c[1]);
  await sequelize.query("UPDATE deals SET ends_at = now() - interval '1 minute', go_live_at = now() - interval '2 hours' WHERE id = :id", { replacements: { id: deal.id } });
  const { runDealTransitions } = require('../src/worker/jobs/dealTransitions');
  await runDealTransitions();
  await viewer.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.status === 'ENDED');
  await viewer.close();
});

test('logout closes that stream (and only that one)', async () => {
  const cookie = await loginAs(customerAccount(7)); // a separate session
  const mine = await stream(cookie);
  const other = await stream(c[7]); // same user, another session
  await mine.waitFor((e) => e.event === 'ready');
  assert.equal((await api('POST', '/auth/logout', { cookie })).status, 204);
  assert.equal(await mine.waitClosed(3000), true, 'the logged-out stream was closed');
  assert.equal(mine.of('logout').length, 1);
  await sleep(300);
  assert.equal(other.closed, false, 'the other session keeps streaming');
  await other.close();
});

test('an Admin deactivating an account closes its open stream at once', async () => {
  const email = SSE_USER;
  const reg = await api('POST', '/auth/register', { body: { name: 'Stream Tester', email, password: 'Sse@12345678' } });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const s = await stream(reg.cookie);
  await s.waitFor((e) => e.event === 'ready');
  assert.equal((await api('PATCH', `/users/${reg.body.user.id}`, { cookie: c.admin, body: { is_active: false } })).status, 200);
  assert.equal(await s.waitClosed(3000), true);
  assert.equal(s.of('logout').length, 1);
  assert.equal((await stream(reg.cookie)).status, 401, 'and a new stream is refused');
});

test('at most 3 streams per user (test setting): opening a 4th closes the oldest', async () => {
  const cookie = await loginAs(customerAccount(8));
  const streams = [];
  for (let i = 0; i < 4; i += 1) { streams.push(await stream(cookie)); await sleep(50); } // eslint-disable-line no-await-in-loop
  assert.equal(await streams[0].waitClosed(3000), true);
  assert.equal(streams[0].of('bye')[0].reason, 'too_many_connections');
  assert.equal(streams[1].closed, false);
  assert.equal(streams[3].closed, false);
  await Promise.all(streams.map((s) => s.close()));
});

test('if the server loses its PostgreSQL listener it reconnects, tells clients to resync, and events flow again', async () => {
  const viewer = await stream(c[1]);
  await viewer.waitFor((e) => e.event === 'ready');
  const killed = await select(
    "SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE application_name = :name",
    { name: `dealdrop-realtime-${process.pid}` },
  );
  assert.equal(killed.length, 1, 'found exactly this process\'s listener connection');
  await viewer.waitFor((e) => e.event === 'resync', 8000);

  const deal = await FX.createLiveDeal(c.manager, { total_stock: 3, per_customer_limit: 1 });
  await FX.reserve(c[2], deal.id, 1);
  await viewer.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.available_stock === 2, 8000);
  await viewer.close();
});

test('a rush: 8 customers reserve at the same moment; the viewer always ends on the true final stock', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 40, per_customer_limit: 1 });
  const viewer = await stream(c[1]);
  await viewer.waitFor((e) => e.event === 'ready');
  const customers = [];
  for (let n = 1; n <= 8; n += 1) customers.push(c[n]);
  await Promise.all(customers.map((cookie) => FX.reserve(cookie, deal.id, 1)));
  const final = (await FX.getDeal(deal.id)).available_stock;
  await viewer.waitFor((e) => e.event === 'deal' && e.data.id === deal.id && e.data.available_stock === final);
  const seen = viewer.of('deal').filter((d) => d.id === deal.id);
  assert.ok(seen.length >= 1 && seen.length <= 9);
  assert.equal(seen[seen.length - 1].available_stock, final);
  await viewer.close();
});
