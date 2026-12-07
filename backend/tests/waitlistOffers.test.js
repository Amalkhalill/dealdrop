'use strict';

// Batch 14 test: waitlist offers (hand-over on release, accept, decline, expiry, races) over real HTTP
// and a real PostgreSQL. Test deals are titled "OTEST-DEAL ...".

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');
const { expireDueHolds } = require('../src/services/reservationService');
const { runDealTransitions } = require('../src/worker/jobs/dealTransitions');

const FX = createFixtures('OTEST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const c = {};
const CARD_OK = '4242 4242 4242 4242';

const join = (cookie, dealId) => api('POST', `/deals/${dealId}/waitlist`, { cookie, headers: { 'Idempotency-Key': FX.nextKey('w') } });
const leave = (cookie, dealId) => api('DELETE', `/deals/${dealId}/waitlist`, { cookie, headers: { 'Idempotency-Key': FX.nextKey('l') } });
const cancel = (cookie, id) => api('POST', `/reservations/${id}/cancel`, { cookie });
const accept = (cookie, id, key = FX.nextKey('a')) => api('POST', `/reservations/${id}/accept-offer`, { cookie, headers: { 'Idempotency-Key': key } });
const decline = (cookie, id, key = FX.nextKey('d')) => api('POST', `/reservations/${id}/decline-offer`, { cookie, headers: { 'Idempotency-Key': key } });
const pay = (cookie, id) => api('POST', `/reservations/${id}/pay`, { cookie, body: { card_number: CARD_OK }, headers: { 'Idempotency-Key': FX.nextKey('pay') } });
const expireNow = (id) => sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id } });
const entries = (dealId) => select('SELECT e.*, u.email FROM waitlist_entries e JOIN users u ON u.id = e.user_id WHERE e.deal_id = :dealId ORDER BY e.id', { dealId });
const entryOf = async (dealId, n) => (await entries(dealId)).filter((e) => e.email === customerAccount(n).email).pop();
const holdOf = async (dealId, n) => (await select(
  "SELECT r.* FROM reservations r JOIN users u ON u.id = r.user_id WHERE r.deal_id = :dealId AND u.email = :e AND r.status = 'ACTIVE_HOLD' ORDER BY r.id LIMIT 1",
  { dealId, e: customerAccount(n).email }))[0];
const waitingCount = async (dealId) => (await entries(dealId)).filter((e) => e.status === 'WAITING').length;

// A SOLD_OUT deal: 2 units, limit 2; customers 1 and 2 hold one unit each.
async function soldOutDeal(overrides = {}) {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 2, per_customer_limit: 2, ...overrides });
  assert.equal((await FX.reserve(c[1], deal.id, 1)).status, 201);
  assert.equal((await FX.reserve(c[2], deal.id, 1)).status, 201);
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');
  return deal;
}
const stock = async (id) => { const d = await FX.getDeal(id); return [d.status, d.available_stock, d.held_stock, d.sold_stock]; };

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  for (let n = 1; n <= 12; n += 1) c[n] = await loginAs(customerAccount(n)); // eslint-disable-line no-await-in-loop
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

test('hand-over: cancelling a hold offers the unit to the first waiter; the deal stays SOLD_OUT and nobody else can take it', async () => {
  const deal = await soldOutDeal();
  assert.equal((await join(c[3], deal.id)).status, 201);
  assert.equal((await join(c[4], deal.id)).status, 201);
  const h1 = await holdOf(deal.id, 1);
  assert.equal((await cancel(c[1], h1.id)).status, 200);

  const e3 = await entryOf(deal.id, 3);
  assert.equal(e3.status, 'OFFERED');
  assert.equal((await entryOf(deal.id, 4)).status, 'WAITING');
  const offer = (await FX.getReservation(e3.offer_reservation_id));
  assert.equal(offer.status, 'OFFERED');
  assert.equal(offer.quantity, 1);
  assert.deepEqual(await stock(deal.id), ['SOLD_OUT', 0, 2, 0]);
  assert.equal((await FX.reserve(c[5], deal.id, 1)).body.error.code, 'SOLD_OUT');

  const types = (await select('SELECT entry_type, actor_type FROM ledger_entries WHERE reservation_id IN (:a, :b) ORDER BY id', { a: h1.id, b: offer.id })).map((r) => `${r.entry_type}/${r.actor_type}`);
  assert.deepEqual(types, ['reserve/user', 'release/user', 'reserve/system']);
  await FX.assertBalanced(c.admin, deal.id);

  // the customer sees the offer with its expiry in their own entry
  const mine = await api('GET', `/deals/${deal.id}/waitlist`, { cookie: c[3] });
  assert.equal(mine.body.entry.status, 'OFFERED');
  assert.ok(mine.body.entry.offer_expires_at);
});

test('FIFO: two releases go to the first and the second waiter, in order', async () => {
  const deal = await soldOutDeal();
  for (const n of [3, 4, 5]) assert.equal((await join(c[n], deal.id)).status, 201); // eslint-disable-line no-await-in-loop
  assert.equal((await cancel(c[1], (await holdOf(deal.id, 1)).id)).status, 200);
  assert.equal((await cancel(c[2], (await holdOf(deal.id, 2)).id)).status, 200);
  assert.equal((await entryOf(deal.id, 3)).status, 'OFFERED');
  assert.equal((await entryOf(deal.id, 4)).status, 'OFFERED');
  assert.equal((await entryOf(deal.id, 5)).status, 'WAITING');
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');
  await FX.assertBalanced(c.admin, deal.id);
});

test('accept: the offer becomes a normal hold with the full hold time, can be paid, and the replay returns the same answer', async () => {
  const deal = await soldOutDeal({ hold_minutes: 10 });
  await join(c[3], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  const offerId = (await entryOf(deal.id, 3)).offer_reservation_id;

  const key = FX.nextKey('a');
  const res = await accept(c[3], offerId, key);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.reservation.status, 'ACTIVE_HOLD');
  const [row] = await select("SELECT extract(epoch FROM (expires_at - now())) / 60 AS m FROM reservations WHERE id = :id", { id: offerId });
  assert.ok(Number(row.m) > 9.5 && Number(row.m) <= 10, `hold time ~10 min, got ${row.m}`);
  assert.equal((await entryOf(deal.id, 3)).status, 'ACCEPTED');
  assert.deepEqual(await stock(deal.id), ['SOLD_OUT', 0, 2, 0], 'accepting moves no stock');

  const replay = await accept(c[3], offerId, key);
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal((await accept(c[3], offerId)).status, 409, 'a second accept with a new key is refused');

  const paid = await pay(c[3], offerId);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal((await FX.getReservation(offerId)).status, 'CONFIRMED');
  assert.deepEqual(await stock(deal.id), ['SOLD_OUT', 0, 1, 1]);
  await FX.assertBalanced(c.admin, deal.id);
});

test('permissions: another customer gets 404, staff get 403, and an OFFERED reservation cannot be paid or cancelled as if it were a hold', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  const offerId = (await entryOf(deal.id, 3)).offer_reservation_id;

  assert.equal((await accept(c[7], offerId)).status, 404);
  assert.equal((await decline(c[7], offerId)).status, 404);
  assert.equal((await accept(c.manager, offerId)).status, 403);
  assert.equal((await accept(c.admin, offerId)).status, 403);
  assert.equal((await api('POST', `/reservations/${offerId}/accept-offer`, { cookie: c[3] })).status, 400, 'Idempotency-Key is required');
  assert.equal((await pay(c[3], offerId)).status, 409);
  assert.equal((await cancel(c[3], offerId)).status, 409);
  assert.equal((await FX.getReservation(offerId)).status, 'OFFERED', 'nothing above changed the offer');

  // a normal hold cannot be "accepted"
  const h2 = await holdOf(deal.id, 2);
  assert.equal((await accept(c[2], h2.id)).status, 409);
});

test('decline: the unit goes to the next waiter; the last decline returns it to the public (deal LIVE)', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);

  const o3 = (await entryOf(deal.id, 3)).offer_reservation_id;
  assert.equal((await decline(c[3], o3)).status, 200);
  assert.equal((await FX.getReservation(o3)).status, 'CANCELLED');
  assert.equal((await entryOf(deal.id, 3)).status, 'MISSED');
  assert.equal((await entryOf(deal.id, 4)).status, 'OFFERED');
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');

  const o4 = (await entryOf(deal.id, 4)).offer_reservation_id;
  assert.equal((await decline(c[4], o4)).status, 200);
  assert.deepEqual(await stock(deal.id), ['LIVE', 1, 1, 0]);
  assert.equal(await waitingCount(deal.id), 0);
  // the customer who declined left the queue; rejoining is refused while stock is public
  assert.equal((await join(c[3], deal.id)).body.error.code, 'STOCK_AVAILABLE');
  await FX.assertBalanced(c.admin, deal.id);
});

test('expiry: a missed offer moves on to the next waiter; the last missed offer returns the unit to the public; a second sweep changes nothing', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);

  const o3 = (await entryOf(deal.id, 3)).offer_reservation_id;
  await expireNow(o3);
  await expireDueHolds();
  assert.equal((await FX.getReservation(o3)).status, 'EXPIRED');
  assert.equal((await entryOf(deal.id, 3)).status, 'MISSED');
  assert.equal((await entryOf(deal.id, 4)).status, 'OFFERED');

  const o4 = (await entryOf(deal.id, 4)).offer_reservation_id;
  await expireNow(o4);
  await expireDueHolds();
  await expireDueHolds();
  assert.deepEqual(await stock(deal.id), ['LIVE', 1, 1, 0]);
  assert.deepEqual((await select("SELECT entry_type FROM ledger_entries WHERE reservation_id = :id ORDER BY id", { id: o4 })).map((r) => r.entry_type), ['reserve', 'expire']);
  await FX.assertBalanced(c.admin, deal.id);
});

test('race: accepting an offer whose time has run out is refused (OFFER_EXPIRED) even before the sweep, and the unit still reaches the next waiter', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  const o3 = (await entryOf(deal.id, 3)).offer_reservation_id;
  await expireNow(o3);

  const late = await accept(c[3], o3);
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'OFFER_EXPIRED');
  assert.equal((await FX.getReservation(o3)).status, 'OFFERED', 'a refused accept changes nothing');
  await expireDueHolds();
  assert.equal((await accept(c[3], o3)).body.error.code, 'OFFER_EXPIRED');
  assert.equal((await entryOf(deal.id, 4)).status, 'OFFERED');
  await FX.assertBalanced(c.admin, deal.id);
});

test('race: accept and decline at the same moment - exactly one wins and the books balance (10 rounds)', async () => {
  for (let round = 1; round <= 10; round += 1) {
    const deal = await soldOutDeal(); // eslint-disable-line no-await-in-loop
    await join(c[3], deal.id); // eslint-disable-line no-await-in-loop
    await cancel(c[1], (await holdOf(deal.id, 1)).id); // eslint-disable-line no-await-in-loop
    const offerId = (await entryOf(deal.id, 3)).offer_reservation_id; // eslint-disable-line no-await-in-loop
    const [a, d] = await Promise.all([accept(c[3], offerId), decline(c[3], offerId)]); // eslint-disable-line no-await-in-loop
    assert.equal([a, d].filter((r) => r.status === 200).length, 1, `round ${round}: ${a.status}/${d.status}`);
    assert.ok([a, d].every((r) => [200, 409].includes(r.status)), `round ${round}`);
    await FX.assertBalanced(c.admin, deal.id); // eslint-disable-line no-await-in-loop
  }
});

test('race: accept against the expiry moment - the answer is always consistent (15 rounds)', async () => {
  let accepted = 0;
  let expired = 0;
  for (let round = 0; round < 15; round += 1) {
    const deal = await soldOutDeal(); // eslint-disable-line no-await-in-loop
    await join(c[3], deal.id); // eslint-disable-line no-await-in-loop
    await cancel(c[1], (await holdOf(deal.id, 1)).id); // eslint-disable-line no-await-in-loop
    const offerId = (await entryOf(deal.id, 3)).offer_reservation_id; // eslint-disable-line no-await-in-loop
    await sequelize.query(`UPDATE reservations SET expires_at = clock_timestamp() + interval '${40 + (round % 5) * 10} milliseconds' WHERE id = :id`, { replacements: { id: offerId } }); // eslint-disable-line no-await-in-loop
    const [res] = await Promise.all([accept(c[3], offerId), new Promise((r) => { setTimeout(r, 45); }).then(() => expireDueHolds())]); // eslint-disable-line no-await-in-loop
    await new Promise((r) => { setTimeout(r, 120); }); // eslint-disable-line no-await-in-loop
    await expireDueHolds(); // eslint-disable-line no-await-in-loop
    const final = (await FX.getReservation(offerId)).status; // eslint-disable-line no-await-in-loop
    if (res.status === 200) {
      accepted += 1;
      assert.equal(final, 'ACTIVE_HOLD');
      assert.equal((await entryOf(deal.id, 3)).status, 'ACCEPTED'); // eslint-disable-line no-await-in-loop
    } else {
      expired += 1;
      assert.equal(res.body.error.code, 'OFFER_EXPIRED');
      assert.equal(final, 'EXPIRED');
      assert.equal((await entryOf(deal.id, 3)).status, 'MISSED'); // eslint-disable-line no-await-in-loop
      assert.equal((await FX.getDeal(deal.id)).status, 'LIVE');
    }
    await FX.assertBalanced(c.admin, deal.id); // eslint-disable-line no-await-in-loop
  }
  assert.equal(accepted + expired, 15);
});

test('two releases at the same instant: two different waiters each get exactly one unit; the third keeps waiting', async () => {
  const deal = await soldOutDeal();
  for (const n of [3, 4, 5]) await join(c[n], deal.id); // eslint-disable-line no-await-in-loop
  const [a, b] = await Promise.all([cancel(c[1], (await holdOf(deal.id, 1)).id), cancel(c[2], (await holdOf(deal.id, 2)).id)]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  const offers = await select("SELECT user_id FROM reservations WHERE deal_id = :id AND status = 'OFFERED'", { id: deal.id });
  assert.equal(offers.length, 2);
  assert.equal(new Set(offers.map((o) => o.user_id)).size, 2);
  assert.equal(await waitingCount(deal.id), 1);
  assert.deepEqual(await stock(deal.id), ['SOLD_OUT', 0, 2, 0]);
  await FX.assertBalanced(c.admin, deal.id);
});

test('limit: a waiter who has reached the per-customer limit is closed (limit_reached) and the next customer gets the unit', async () => {
  const deal = await soldOutDeal({ per_customer_limit: 2 });
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  // customer 3 now holds the limit with confirmed purchases (set up directly, stock kept balanced)
  const [u3] = await select('SELECT id FROM users WHERE email = :e', { e: customerAccount(3).email });
  await sequelize.query('UPDATE deals SET total_stock = total_stock + 2, starting_stock = starting_stock + 2, sold_stock = sold_stock + 2 WHERE id = :id', { replacements: { id: deal.id } });
  const [[cr]] = await sequelize.query("INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at) VALUES (:d, :u, 2, 'CONFIRMED', now()) RETURNING id", { replacements: { d: deal.id, u: u3.id } });
  await sequelize.query(
    `INSERT INTO ledger_entries (deal_id, reservation_id, entry_type, delta_available, delta_held, delta_sold, actor_type, reason)
     VALUES (:d, :r, 'reserve', -2, 2, 0, 'system', 'test setup'), (:d, :r, 'confirm', 0, -2, 2, 'system', 'test setup')`,
    { replacements: { d: deal.id, r: cr.id } },
  );
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  const e3 = await entryOf(deal.id, 3);
  assert.equal(e3.status, 'CLOSED');
  assert.equal(e3.close_reason, 'limit_reached');
  assert.equal((await entryOf(deal.id, 4)).status, 'OFFERED');
  await FX.assertBalanced(c.admin, deal.id);
});

test('partial hand-over: releasing 2 units with one waiter offers one and makes one public', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 2, per_customer_limit: 2 });
  const big = await FX.reserve(c[1], deal.id, 2);
  assert.equal(big.status, 201);
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');
  await join(c[3], deal.id);
  assert.equal((await cancel(c[1], big.body.reservation.id)).status, 200);
  assert.equal((await entryOf(deal.id, 3)).status, 'OFFERED');
  assert.deepEqual(await stock(deal.id), ['LIVE', 1, 1, 0]);
  assert.equal(await waitingCount(deal.id), 0);
  await FX.assertBalanced(c.admin, deal.id);
});

test('a customer who left the queue is skipped; the next one is offered the unit', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  assert.equal((await leave(c[3], deal.id)).status, 200);
  await cancel(c[1], (await holdOf(deal.id, 1)).id);
  assert.equal((await entryOf(deal.id, 3)).status, 'CANCELLED');
  assert.equal((await entryOf(deal.id, 4)).status, 'OFFERED');
  assert.equal((await leave(c[4], deal.id)).status, 409, 'an active offer cannot be left');
});

test('deal ended: waiting customers are closed, an open offer cannot be accepted, nothing is offered afterwards, units return to stock', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);
  await cancel(c[1], (await holdOf(deal.id, 1)).id); // 3 holds an offer, 4 waits
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: deal.id } });
  await runDealTransitions();
  assert.equal((await FX.getDeal(deal.id)).status, 'ENDED');
  const e4 = await entryOf(deal.id, 4);
  assert.equal(e4.status, 'CLOSED');
  assert.equal(e4.close_reason, 'deal_ended');
  const offerId = (await entryOf(deal.id, 3)).offer_reservation_id;
  const res = await accept(c[3], offerId);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'DEAL_NOT_LIVE');

  assert.equal((await cancel(c[2], (await holdOf(deal.id, 2)).id)).status, 200);
  assert.equal((await select("SELECT 1 FROM reservations WHERE deal_id = :id AND status = 'OFFERED'", { id: deal.id })).length, 1, 'no new offer on an ended deal');
  await expireNow(offerId);
  await expireDueHolds();
  assert.deepEqual(await stock(deal.id), ['ENDED', 2, 0, 0]);
  await FX.assertBalanced(c.admin, deal.id);
});

test('a hold that is already paid before the deal ends keeps working (existing holds pay until their own expiry)', async () => {
  const deal = await soldOutDeal();
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: deal.id } });
  await runDealTransitions();
  assert.equal((await FX.getDeal(deal.id)).status, 'ENDED');
  const h = await holdOf(deal.id, 1);
  assert.equal((await pay(c[1], h.id)).status, 200);
  assert.equal((await FX.getReservation(h.id)).status, 'CONFIRMED');
});

test('payment path: a hold released after a failed payment (declined after expiry) is handed to the waiter too', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  const { releaseHold } = require('../src/services/reservationService');
  const stock = require('../sql/stock.sql');
  const h = await holdOf(deal.id, 1);
  await sequelize.transaction(async (transaction) => {
    const locked = await stock.lockReservation(transaction, h.id);
    await releaseHold(transaction, locked, {
      toStatus: 'EXPIRED', entryType: 'expire', reason: 'Payment declined after the hold expired', actorType: 'system', actorId: null,
    });
  });
  assert.equal((await entryOf(deal.id, 3)).status, 'OFFERED');
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');
  await FX.assertBalanced(c.admin, deal.id);
});

test('stress: 12 rounds of joins racing with cancels - public stock never coexists with a waiting customer', async () => {
  for (let round = 0; round < 12; round += 1) {
    const deal = await soldOutDeal(); // eslint-disable-line no-await-in-loop
    if (round % 2) await join(c[3], deal.id); // eslint-disable-line no-await-in-loop
    const h1 = await holdOf(deal.id, 1); // eslint-disable-line no-await-in-loop
    const h2 = await holdOf(deal.id, 2); // eslint-disable-line no-await-in-loop
    const jobs = [join(c[4], deal.id), join(c[5], deal.id), cancel(c[1], h1.id)];
    if (round % 3) jobs.push(cancel(c[2], h2.id));
    const out = await Promise.all(jobs); // eslint-disable-line no-await-in-loop
    for (const r of out) assert.ok([200, 201, 409].includes(r.status), `round ${round}: ${r.status} ${JSON.stringify(r.body)}`);
    const d = await FX.getDeal(deal.id); // eslint-disable-line no-await-in-loop
    assert.equal(d.available_stock + d.held_stock + d.sold_stock, d.total_stock);
    if (d.available_stock > 0) assert.equal(await waitingCount(deal.id), 0, `round ${round}: public stock but a customer is waiting`); // eslint-disable-line no-await-in-loop
    await FX.assertBalanced(c.admin, deal.id); // eslint-disable-line no-await-in-loop
  }
});
