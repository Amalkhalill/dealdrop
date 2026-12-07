'use strict';

// Phase 6 + 7 test: the payment flow over real HTTP, a real PostgreSQL and the REAL payment mock
// (run it inside the api container: docker compose exec api npm test).
//
// Test deals are titled "PTEST-DEAL ...". To stay deterministic while the real worker is also
// running, each test "freezes" its payment (next_check_at far in the future) and then drives the
// reconciliation itself with reconcileOne(paymentId). Dead-mock tests point the client at a
// closed port; the real mock is only used for what it is good at (approve, decline, silent card).

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const env = require('../src/config/env');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');
const mock = require('../src/services/paymentClient');
const { reconcileOne } = require('../src/services/paymentReconcileService');
const { applyChargeResult } = require('../src/services/paymentResultService');
const { expireDueHolds } = require('../src/services/reservationService');
const { chargeKeyFor, backoffSeconds } = require('../src/domain/paymentRules');

const FX = createFixtures('PTEST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const c = {};
const CARD = { ok: '4242 4242 4242 4242', declined: '4000 0000 0000 0002', silent: '4000 0000 0000 0119', unknown: '1234 5678 9012 3456' };
const DEAD_MOCK = { baseUrl: 'http://127.0.0.1:9', timeoutMs: 1000 }; // port 9 = nothing listens
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  c.c1 = await loginAs(customerAccount(1));
  c.c2 = await loginAs(customerAccount(2));
  c.c3 = await loginAs(customerAccount(3));
});

afterEach(() => mock.reset());

after(async () => {
  mock.reset();
  await FX.cleanup();
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

// ------------------------------------------------------------------ helpers
const payReq = (cookie, reservationId, card, key = FX.nextKey('pay'), extra = {}) =>
  api('POST', `/reservations/${reservationId}/pay`, { cookie, body: { card_number: card, ...extra }, headers: { 'Idempotency-Key': key } });

async function startHold(cookie, { quantity = 1, deal = {} } = {}) {
  const d = await FX.createLiveDeal(c.manager, { total_stock: 10, per_customer_limit: 2, deal_price: 60, ...deal });
  const res = await FX.reserve(cookie, d.id, quantity);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { deal: d, reservation: res.body.reservation };
}

const getPayments = (reservationId) => select('SELECT * FROM payments WHERE reservation_id = :reservationId ORDER BY id', { reservationId });
const stockOf = async (dealId) => { const d = await FX.getDeal(dealId); return [d.available_stock, d.held_stock, d.sold_stock]; };
const ledgerTypes = async (reservationId) =>
  (await select('SELECT entry_type FROM ledger_entries WHERE reservation_id = :reservationId ORDER BY id', { reservationId })).map((r) => r.entry_type);
const freeze = (paymentId) => sequelize.query("UPDATE payments SET next_check_at = now() + interval '1 hour' WHERE id = :paymentId", { replacements: { paymentId } });
const expireNow = (reservationId) => sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :reservationId", { replacements: { reservationId } });

// Pay while the mock is unreachable: the outcome is unknown -> 202, units stay held.
async function startUnknownPayment(cookie, opts) {
  const hold = await startHold(cookie, opts);
  mock.configure(DEAD_MOCK);
  const key = FX.nextKey('pay');
  const res = await payReq(cookie, hold.reservation.id, CARD.ok, key);
  mock.reset();
  assert.equal(res.status, 202, JSON.stringify(res.body));
  const [payment] = await getPayments(hold.reservation.id);
  await freeze(payment.id);
  return { ...hold, payment, key };
}

// ------------------------------------------------------------------ approved
test('PAY approved: reservation CONFIRMED, held -> sold, ledger confirm, only last4 stored', async () => {
  const { deal, reservation } = await startHold(c.c1, { quantity: 2 });
  const key = FX.nextKey('pay');
  const res = await payReq(c.c1, reservation.id, CARD.ok, key);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.payment.status, 'APPROVED');
  assert.equal(res.body.payment.amount, '120.00', 'amount = deal price x quantity, computed by the server');
  assert.equal(res.body.reservation.status, 'CONFIRMED');

  assert.deepEqual(await stockOf(deal.id), [8, 0, 2]);
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve', 'confirm']);
  const events = await select('SELECT to_status FROM reservation_events WHERE reservation_id = :id ORDER BY id', { id: reservation.id });
  assert.deepEqual(events.map((e) => e.to_status), ['ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED']);

  const [payment] = await getPayments(reservation.id);
  assert.equal(payment.card_last4, '4242');
  assert.equal(payment.status, 'APPROVED');
  // The full card number is nowhere in what we stored.
  const stored = JSON.stringify(payment) + JSON.stringify(await select('SELECT response_body FROM idempotency_keys WHERE "key" = :key', { key }));
  assert.ok(!stored.includes('4242424242424242') && !stored.includes('4242 4242'), 'card number leaked into the database');

  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ declined / invalid
test('PAY declined: 402, hold continues, stock unchanged, a new attempt (new key) works', async () => {
  const { deal, reservation } = await startHold(c.c1);
  const key = FX.nextKey('pay');
  const res = await payReq(c.c1, reservation.id, CARD.declined, key);
  assert.equal(res.status, 402, JSON.stringify(res.body));
  assert.equal(res.body.error.code, 'PAYMENT_DECLINED');
  assert.equal(res.body.error.details[0].reason, 'insufficient_funds');
  assert.equal(res.body.reservation.status, 'ACTIVE_HOLD');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0], 'a decline never changes stock');

  const replay = await payReq(c.c1, reservation.id, CARD.declined, key);
  assert.equal(replay.status, 402);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');

  const retry = await payReq(c.c1, reservation.id, CARD.ok);
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal((await getPayments(reservation.id)).length, 2);
  assert.deepEqual(await stockOf(deal.id), [9, 0, 1]);
  await FX.assertBalanced(c.admin, deal.id);
});

test('PAY invalid card: DECLINED with reason invalid_card, hold continues; bad card shapes are 400', async () => {
  const { deal, reservation } = await startHold(c.c1);
  const res = await payReq(c.c1, reservation.id, CARD.unknown);
  assert.equal(res.status, 402);
  assert.equal(res.body.error.details[0].reason, 'invalid_card');
  assert.equal(res.body.reservation.status, 'ACTIVE_HOLD');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0]);

  assert.equal((await payReq(c.c1, reservation.id, '123')).status, 400);
  const noCard = await api('POST', `/reservations/${reservation.id}/pay`, { cookie: c.c1, body: {}, headers: { 'Idempotency-Key': FX.nextKey() } });
  assert.equal(noCard.status, 400);
  assert.equal(noCard.body.error.code, 'VALIDATION_ERROR');
  const noKey = await api('POST', `/reservations/${reservation.id}/pay`, { cookie: c.c1, body: { card_number: CARD.ok } });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal(JSON.stringify(noCard.body).includes('1234'), false);
});

// ------------------------------------------------------------------ authorization
test('PAY authorization: wrong owner 404, staff 403, anonymous 401, wrong state 409, unknown 404', async () => {
  const { reservation } = await startHold(c.c1);
  assert.equal((await payReq(c.c2, reservation.id, CARD.ok)).status, 404, 'someone else\'s reservation looks like it does not exist');
  assert.equal((await payReq(c.manager, reservation.id, CARD.ok)).status, 403);
  assert.equal((await payReq(c.admin, reservation.id, CARD.ok)).status, 403);
  assert.equal((await payReq(undefined, reservation.id, CARD.ok)).status, 401);
  assert.equal((await payReq(c.c1, 999999999, CARD.ok)).status, 404);
  assert.equal((await getPayments(reservation.id)).length, 0, 'no refused request may create a payment');
  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'ACTIVE_HOLD');

  const cancelled = await api('POST', `/reservations/${reservation.id}/cancel`, { cookie: c.c1 });
  assert.equal(cancelled.status, 200);
  const wrongState = await payReq(c.c1, reservation.id, CARD.ok);
  assert.equal(wrongState.status, 409);
  assert.equal(wrongState.body.error.code, 'INVALID_STATE');
});

// ------------------------------------------------------------------ pay vs expiry
test('PAY after the hold expired (sweep not run yet): 409 HOLD_EXPIRED, no payment, expiry then releases', async () => {
  const { deal, reservation } = await startHold(c.c1);
  await expireNow(reservation.id);
  const res = await payReq(c.c1, reservation.id, CARD.ok);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'HOLD_EXPIRED');
  assert.equal((await getPayments(reservation.id)).length, 0);

  await expireDueHolds();
  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'EXPIRED');
  assert.deepEqual(await stockOf(deal.id), [10, 0, 0]);
  await FX.assertBalanced(c.admin, deal.id);
});

test('PAY vs EXPIRY race: whichever wins, the result is consistent and stock balances', async () => {
  const holds = [];
  for (let i = 0; i < 6; i += 1) holds.push(await startHold(c.c1)); // eslint-disable-line no-await-in-loop
  for (const h of holds) {
    await sequelize.query("UPDATE reservations SET expires_at = now() + interval '250 milliseconds' WHERE id = :id", { replacements: { id: h.reservation.id } }); // eslint-disable-line no-await-in-loop
  }
  await sleep(200); // pay requests now arrive right around the expiry moment
  const sweeping = (async () => { for (let i = 0; i < 12; i += 1) { await expireDueHolds(); await sleep(60); } })(); // eslint-disable-line no-await-in-loop
  const results = await Promise.all(holds.map((h) => payReq(c.c1, h.reservation.id, CARD.ok)));
  await sweeping;
  await expireDueHolds();

  for (let i = 0; i < holds.length; i += 1) {
    const { deal, reservation } = holds[i];
    const status = (await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status;
    if (results[i].status === 200) {
      assert.equal(status, 'CONFIRMED');
      assert.deepEqual(await stockOf(deal.id), [9, 0, 1]);
    } else {
      assert.equal(results[i].status, 409, JSON.stringify(results[i].body));
      assert.equal(results[i].body.error.code, 'HOLD_EXPIRED');
      assert.equal(status, 'EXPIRED');
      assert.deepEqual(await stockOf(deal.id), [10, 0, 0]);
    }
    await FX.assertBalanced(c.admin, deal.id); // eslint-disable-line no-await-in-loop
  }
});

// ------------------------------------------------------------------ idempotency
test('PAY duplicate request (same key): one payment, one confirm, same answer', async () => {
  const { deal, reservation } = await startHold(c.c1);
  const key = FX.nextKey('pay');
  const first = await payReq(c.c1, reservation.id, CARD.ok, key);
  const second = await payReq(c.c1, reservation.id, CARD.ok, key);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(second.headers.get('idempotent-replayed'), 'true');
  assert.deepEqual(second.body, first.body);
  assert.equal((await getPayments(reservation.id)).length, 1);
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve', 'confirm']);
  assert.deepEqual(await stockOf(deal.id), [9, 0, 1]);
});

test('PAY the same request 5 times AT THE SAME TIME: exactly one payment and one confirm', async () => {
  const { deal, reservation } = await startHold(c.c1);
  const key = FX.nextKey('pay');
  const results = await Promise.all(Array.from({ length: 5 }, () => payReq(c.c1, reservation.id, CARD.ok, key)));
  for (const r of results) assert.ok([200, 202].includes(r.status), `unexpected ${r.status} ${JSON.stringify(r.body)}`);
  assert.ok(results.some((r) => r.status === 200));
  assert.equal((await getPayments(reservation.id)).length, 1);
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve', 'confirm']);
  assert.deepEqual(await stockOf(deal.id), [9, 0, 1]);
  await FX.assertBalanced(c.admin, deal.id);
});

test('PAY two different keys at the same time: only one is charged', async () => {
  const { deal, reservation } = await startHold(c.c1);
  const results = await Promise.all([payReq(c.c1, reservation.id, CARD.ok), payReq(c.c1, reservation.id, CARD.ok)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await getPayments(reservation.id)).length, 1);
  assert.deepEqual(await stockOf(deal.id), [9, 0, 1]);
});

test('PAY same key with a different payload: 409 IDEMPOTENCY_CONFLICT, nothing new created', async () => {
  const { reservation } = await startHold(c.c1);
  const key = FX.nextKey('pay');
  assert.equal((await payReq(c.c1, reservation.id, CARD.declined, key)).status, 402);
  const conflict = await payReq(c.c1, reservation.id, CARD.ok, key);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal((await getPayments(reservation.id)).length, 1);
});

test('PAY random mode is refused unless the server enables it', { skip: env.apiAllowRandomPayments }, async () => {
  const { reservation } = await startHold(c.c1);
  const res = await api('POST', `/reservations/${reservation.id}/pay`, {
    cookie: c.c1, body: { payment_mode: 'random' }, headers: { 'Idempotency-Key': FX.nextKey() },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'RANDOM_PAYMENTS_DISABLED');
});

// ------------------------------------------------------------------ timeout / delayed approval
test('PAY timeout (silent card): 202 PAYMENT_PENDING, expiry does NOT release it, delayed approval confirms', { timeout: 90000 }, async () => {
  const { deal, reservation } = await startHold(c.c1);
  mock.configure({ timeoutMs: 1000 }); // give up waiting long before the mock's 15 s of silence
  const key = FX.nextKey('pay');
  const res = await payReq(c.c1, reservation.id, CARD.silent, key);
  mock.reset();
  assert.equal(res.status, 202, JSON.stringify(res.body));
  assert.equal(res.body.payment.status, 'PENDING');
  assert.equal(res.body.reservation.status, 'PAYMENT_PENDING');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0], 'a timeout is not a decline: units stay held');

  const [payment] = await getPayments(reservation.id);
  await freeze(payment.id);

  // The hold's time runs out while the payment is unresolved: the expiry sweep must leave it alone.
  await expireNow(reservation.id);
  await expireDueHolds();
  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'PAYMENT_PENDING');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0]);

  // Asking the mock too early: it is still pending, nothing changes.
  const early = await reconcileOne(payment.id);
  assert.equal(early.result, 'still_pending');

  // The mock approves 15 s after the charge was created. Poll like the worker would.
  let outcome = null;
  for (let i = 0; i < 30 && !(outcome && outcome.result === 'confirmed'); i += 1) {
    await sleep(1000); // eslint-disable-line no-await-in-loop
    outcome = await reconcileOne(payment.id); // eslint-disable-line no-await-in-loop
  }
  assert.equal(outcome && outcome.result, 'confirmed', 'the delayed approval should be applied');

  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'CONFIRMED');
  assert.deepEqual(await stockOf(deal.id), [9, 0, 1]);
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve', 'confirm']);

  // Repeating the same result (API and worker at once, or a repeated poll) changes nothing.
  const again = await applyChargeResult(payment.id, { kind: 'approved', amount: '60.00' }, { source: 'test' });
  assert.equal(again.action, 'already_resolved');
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve', 'confirm']);
  assert.equal((await reconcileOne(payment.id)), null, 'a resolved payment is not claimed again');

  // The customer retrying with the same key now gets the FINAL answer.
  const replay = await payReq(c.c1, reservation.id, CARD.silent, key);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.payment.status, 'APPROVED');
  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ decline before / after expiry
test('DECLINE arriving before expiry: hold continues; after expiry: units released (both via the shared function)', async () => {
  const before_ = await startUnknownPayment(c.c1);
  const a = await applyChargeResult(before_.payment.id, { kind: 'declined', reason: 'insufficient_funds' }, { source: 'test' });
  assert.equal(a.action, 'declined_hold_continues');
  assert.equal(a.reservation.status, 'ACTIVE_HOLD');
  assert.deepEqual(await stockOf(before_.deal.id), [9, 1, 0]);

  const after_ = await startUnknownPayment(c.c2);
  await expireNow(after_.reservation.id);
  const b = await applyChargeResult(after_.payment.id, { kind: 'declined', reason: 'insufficient_funds' }, { source: 'test' });
  assert.equal(b.action, 'declined_released');
  assert.equal(b.reservation.status, 'EXPIRED');
  assert.deepEqual(await stockOf(after_.deal.id), [10, 0, 0]);
  assert.deepEqual(await ledgerTypes(after_.reservation.id), ['reserve', 'expire']);

  const twice = await applyChargeResult(after_.payment.id, { kind: 'declined', reason: 'insufficient_funds' }, { source: 'test' });
  assert.equal(twice.action, 'already_resolved');
  assert.deepEqual(await stockOf(after_.deal.id), [10, 0, 0], 'a repeated decline must never release twice');
  await FX.assertBalanced(c.admin, before_.deal.id);
  await FX.assertBalanced(c.admin, after_.deal.id);
});

// ------------------------------------------------------------------ mock down
test('MOCK DOWN: pay answers 202, units stay held, the worker retries with growing pauses and changes nothing', async () => {
  const { deal, reservation, payment } = await startUnknownPayment(c.c1);
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0]);

  mock.configure(DEAD_MOCK);
  const first = await reconcileOne(payment.id);
  assert.equal(first.result, 'provider_unavailable');
  let row = (await getPayments(reservation.id))[0];
  assert.equal(row.status, 'PENDING');
  assert.equal(row.check_failures, 1);
  const second = await reconcileOne(payment.id);
  assert.equal(second.result, 'provider_unavailable');
  row = (await select('SELECT status, check_failures, EXTRACT(EPOCH FROM (next_check_at - now())) AS wait FROM payments WHERE id = :id', { id: payment.id }))[0];
  assert.equal(row.status, 'PENDING');
  assert.equal(row.check_failures, 2);
  assert.ok(Number(row.wait) > backoffSeconds(2) - 3, `next look should be about ${backoffSeconds(2)} s away, got ${row.wait}`);

  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'PAYMENT_PENDING');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0], 'an unreachable mock must never release stock');

  // Mock back, but it never received this charge (the API could not reach it either).
  // Inside the 60 s grace period we wait; after it, "never submitted" is a definitive no.
  mock.reset();
  assert.equal((await reconcileOne(payment.id)).result, 'still_pending');
  await sequelize.query("UPDATE payments SET created_at = now() - interval '2 minutes' WHERE id = :id", { replacements: { id: payment.id } });
  assert.equal((await reconcileOne(payment.id)).result, 'declined_hold_continues');
  assert.equal((await getPayments(reservation.id))[0].failure_reason, 'not_submitted');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0]);
  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ max wait
test('PAYMENT_MAX_WAIT: unreachable mock -> still held; reachable mock -> cancel confirmed -> abandon + release', { timeout: 60000 }, async () => {
  const { deal, reservation } = await startHold(c.c1);
  mock.configure({ timeoutMs: 1000 });
  const res = await payReq(c.c1, reservation.id, CARD.silent); // charge exists at the mock, pending for 15 s
  mock.reset();
  assert.equal(res.status, 202);
  const [payment] = await getPayments(reservation.id);
  await freeze(payment.id);
  await expireNow(reservation.id);
  await sequelize.query("UPDATE payments SET created_at = now() - interval '31 minutes' WHERE id = :id", { replacements: { id: payment.id } });

  // 1) Past the max wait but the mock cannot be reached: the outcome is still unknown -> nothing is released.
  mock.configure(DEAD_MOCK);
  assert.equal((await reconcileOne(payment.id)).result, 'provider_unavailable');
  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'PAYMENT_PENDING');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0]);
  assert.equal((await getPayments(reservation.id))[0].status, 'PENDING');

  // 2) The mock is reachable and the charge is still pending: ask it to CANCEL. Only its confirmation lets us give up.
  mock.reset();
  const done = await reconcileOne(payment.id);
  assert.equal(done.result, 'abandoned_released', JSON.stringify(done));
  const row = (await getPayments(reservation.id))[0];
  assert.equal(row.status, 'ABANDONED');
  assert.ok(row.resolved_at);
  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'EXPIRED');
  assert.deepEqual(await stockOf(deal.id), [10, 0, 0]);
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve', 'expire']);
  const charge = await mock.getCharge(row.charge_key);
  assert.equal(charge.charge.status, 'cancelled', 'a cancelled charge can never be approved later');
  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ late approval -> refund
async function expiredReservationWithApprovedCharge(cookie, suffix) {
  const { deal, reservation } = await startHold(cookie);
  await expireNow(reservation.id);
  await expireDueHolds();
  assert.deepEqual(await stockOf(deal.id), [10, 0, 0]);
  const chargeKey = chargeKeyFor(reservation.id, `late-${FX.run}-${suffix}`);
  const created = await mock.createCharge({ chargeKey, reservationId: reservation.id, amount: '60.00', cardNumber: '4242424242424242' });
  assert.equal(created.charge.status, 'approved');
  return { deal, reservation, chargeKey };
}

test('LATE APPROVAL after the units were released: the charge is refunded, stock untouched, repeat is safe', async () => {
  // (a) approved result arrives for a PENDING payment whose reservation is already EXPIRED
  const a = await expiredReservationWithApprovedCharge(c.c1, 'a');
  const [pa] = await select(
    `INSERT INTO payments (reservation_id, charge_key, amount, card_last4, status, next_check_at)
     VALUES (:rid, :key, 60.00, '4242', 'PENDING', now() + interval '1 hour') RETURNING id`,
    { rid: a.reservation.id, key: a.chargeKey },
  );
  const doneA = await reconcileOne(pa.id);
  assert.equal(doneA.result, 'refunded', JSON.stringify(doneA));
  assert.equal((await getPayments(a.reservation.id))[0].status, 'REFUNDED');
  assert.equal((await mock.getCharge(a.chargeKey)).charge.status, 'refunded');
  assert.deepEqual(await stockOf(a.deal.id), [10, 0, 0], 'a refund never touches stock');
  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: a.reservation.id }))[0].status, 'EXPIRED');
  assert.equal(await reconcileOne(pa.id), null, 'a refunded payment is finished');
  assert.equal((await mock.refundCharge(a.chargeKey)).kind, 'ok', 'refunding twice is harmless');

  // (b) an ABANDONED payment (units released earlier) that turns out to be approved at the mock
  const b = await expiredReservationWithApprovedCharge(c.c2, 'b');
  const [pb] = await select(
    `INSERT INTO payments (reservation_id, charge_key, amount, card_last4, status, failure_reason, next_check_at)
     VALUES (:rid, :key, 60.00, '4242', 'ABANDONED', 'approved_after_release', now() + interval '1 hour') RETURNING id`,
    { rid: b.reservation.id, key: b.chargeKey },
  );
  assert.equal((await reconcileOne(pb.id)).result, 'refunded');
  assert.equal((await getPayments(b.reservation.id))[0].status, 'REFUNDED');
  assert.deepEqual(await stockOf(b.deal.id), [10, 0, 0]);

  await FX.assertBalanced(c.admin, a.deal.id);
  await FX.assertBalanced(c.admin, b.deal.id);
});

// ------------------------------------------------------------------ amount check
test('AMOUNT mismatch: an approval for a different amount is never confirmed', async () => {
  const { deal, reservation, payment } = await startUnknownPayment(c.c3);
  const res = await applyChargeResult(payment.id, { kind: 'approved', amount: '1.00' }, { source: 'test' });
  assert.equal(res.action, 'amount_mismatch');
  assert.equal((await select('SELECT status FROM reservations WHERE id = :id', { id: reservation.id }))[0].status, 'PAYMENT_PENDING');
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0]);
});

// ------------------------------------------------------------------ reservation detail shows payments
test('GET /reservations/:id includes the payment attempts (last4 only)', async () => {
  const { reservation } = await startHold(c.c1);
  await payReq(c.c1, reservation.id, CARD.declined);
  await payReq(c.c1, reservation.id, CARD.ok);
  const res = await api('GET', `/reservations/${reservation.id}`, { cookie: c.c1 });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.reservation.payments.map((p) => p.status), ['DECLINED', 'APPROVED']);
  assert.ok(res.body.reservation.payments.every((p) => /^[0-9]{4}$/.test(p.card_last4)));
});
