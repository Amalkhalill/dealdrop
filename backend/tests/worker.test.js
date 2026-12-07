'use strict';

// Phase 8 test: the worker's schedules, retries and crash recovery against real Redis,
// PostgreSQL and the payment mock (run inside the api container).
//
// These tests use their OWN BullMQ queues (names "dealdrop-test-...") so they never touch the
// real worker's queue. The real worker container is still running while they run, which is fine:
// every sweep is safe to run twice, and the tests only check FINAL database states.
//
// "Crash" is simulated in two honest ways: (1) a worker that is started only AFTER the work
// became due (= the work waited while the worker was down), and (2) a transaction that throws
// half-way (= the process died inside it; PostgreSQL rolls the whole transaction back).

const { test, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { Queue, Worker } = require('bullmq');
const { sequelize } = require('../src/db/sequelize');
const { createRedis } = require('../src/db/redis');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');
const scheduler = require('../src/worker/scheduler');
const mock = require('../src/services/paymentClient');
const stock = require('../sql/stock.sql');
const pay = require('../sql/payment.sql');
const { releaseHold, expireDueHolds } = require('../src/services/reservationService');
const { chargeKeyFor } = require('../src/domain/paymentRules');
const { RESERVATION_STATUS: R, LEDGER_TYPE, ACTOR_TYPE } = require('../src/domain/constants');

const FX = createFixtures('WTEST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const c = {};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const connections = [];
const queues = [];
const workers = [];

const redis = () => { const r = createRedis(); connections.push(r); return r; };
const newQueue = (suffix) => { const q = new Queue(`dealdrop-test-${FX.run}-${suffix}`, { connection: redis() }); queues.push(q); return q; };
const newWorker = (queue, processor) => { const w = new Worker(queue.name, processor, scheduler.workerOptions(redis())); workers.push(w); return w; };

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  c.c1 = await loginAs(customerAccount(1));
  c.c2 = await loginAs(customerAccount(2));
});

afterEach(() => mock.reset());

after(async () => {
  for (const w of workers) await w.close(); // eslint-disable-line no-await-in-loop
  for (const q of queues) { await q.obliterate({ force: true }); await q.close(); } // eslint-disable-line no-await-in-loop
  for (const r of connections) r.disconnect();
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
const stockOf = async (dealId) => { const d = await FX.getDeal(dealId); return [d.available_stock, d.held_stock, d.sold_stock]; };
const ledgerTypes = async (reservationId) =>
  (await select('SELECT entry_type FROM ledger_entries WHERE reservation_id = :reservationId ORDER BY id', { reservationId })).map((r) => r.entry_type);
const statusOf = async (id) => (await select('SELECT status FROM reservations WHERE id = :id', { id }))[0].status;
const expireNow = (id) => sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id } });
const ids = (schedulers) => schedulers.map((s) => s.key ?? s.id ?? s.name).sort();

async function startHold(cookie) {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10, per_customer_limit: 2, deal_price: 60 });
  const res = await FX.reserve(cookie, deal.id, 1);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { deal, reservation: res.body.reservation };
}

async function waitFor(check, { timeoutMs = 30000, everyMs = 500 } = {}) {
  const stopAt = Date.now() + timeoutMs;
  let last;
  while (Date.now() < stopAt) {
    last = await check(); // eslint-disable-line no-await-in-loop
    if (last) return last;
    await sleep(everyMs); // eslint-disable-line no-await-in-loop
  }
  return last;
}

// ------------------------------------------------------------------ schedules
test('SCHEDULES: the three sweeps are registered, registering again changes nothing, old schedulers are removed', async () => {
  const queue = newQueue('sched');
  await queue.upsertJobScheduler('heartbeat', { every: 60000 }, { name: 'heartbeat' }); // a leftover from an old version
  await scheduler.registerSchedulers(queue);
  await scheduler.registerSchedulers(queue); // e.g. a restart
  const list = await queue.getJobSchedulers();
  assert.deepEqual(ids(list), ['deal-transitions', 'hold-expiry', 'payment-reconcile']);
  assert.deepEqual(scheduler.SCHEDULES.map((s) => [s.id, s.every]), [['deal-transitions', 1000], ['hold-expiry', 5000], ['payment-reconcile', 5000]]);
});

test('SCHEDULES: after Redis loses ALL its data, the next worker start restores every schedule', async () => {
  const queue = newQueue('redis-loss');
  await scheduler.registerSchedulers(queue);
  assert.equal((await queue.getJobSchedulers()).length, 3);

  await queue.obliterate({ force: true }); // = Redis was wiped / restarted without its volume
  assert.equal((await queue.getJobSchedulers()).length, 0);

  await scheduler.registerSchedulers(queue); // what the worker does at every start
  assert.deepEqual(ids(await queue.getJobSchedulers()), ['deal-transitions', 'hold-expiry', 'payment-reconcile']);
});

// ------------------------------------------------------------------ retry with exponential backoff
test('RETRY: a sweep that fails is retried with exponential backoff and then succeeds', async () => {
  assert.equal(scheduler.JOB_OPTIONS.attempts, 5);
  assert.deepEqual(scheduler.JOB_OPTIONS.backoff, { type: 'exponential', delay: 1000 });

  const queue = newQueue('retry');
  const calls = [];
  newWorker(queue, (job) => scheduler.processJob(job, {
    flaky: async (j) => { calls.push(Date.now()); if (j.attemptsMade < 2) throw new Error('database restarting'); return 'done'; },
  }));
  // Same options as the real sweeps, only the delay is shortened so the test is quick.
  const job = await queue.add('flaky', {}, { ...scheduler.JOB_OPTIONS, backoff: { type: 'exponential', delay: 200 } });
  const state = await waitFor(async () => ((await job.getState()) === 'completed' ? 'completed' : null), { timeoutMs: 15000, everyMs: 200 });
  assert.equal(state, 'completed');
  assert.equal(calls.length, 3, 'failed twice, succeeded on the third attempt');
  assert.ok(calls[1] - calls[0] >= 180, 'first retry waits about 200 ms');
  assert.ok(calls[2] - calls[1] >= 380, 'second retry waits about 400 ms (doubled)');
});

test('RETRY: a sweep that keeps failing gives up after 5 attempts (and is kept for inspection)', async () => {
  const queue = newQueue('retry-fail');
  let calls = 0;
  newWorker(queue, (job) => scheduler.processJob(job, { broken: async () => { calls += 1; throw new Error('always fails'); } }));
  const job = await queue.add('broken', {}, { ...scheduler.JOB_OPTIONS, backoff: { type: 'exponential', delay: 50 } });
  const state = await waitFor(async () => ((await job.getState()) === 'failed' ? 'failed' : null), { timeoutMs: 15000, everyMs: 200 });
  assert.equal(state, 'failed');
  assert.equal(calls, 5);
});

// ------------------------------------------------------------------ work that waited while the worker was down
test('RECOVERY: work that became due while no worker ran is done by a worker that starts later', { timeout: 90000 }, async () => {
  // 1) a hold whose time ran out
  const expiring = await startHold(c.c1);
  await expireNow(expiring.reservation.id);

  // 2) a SCHEDULED deal whose go-live time passed
  const scheduled = await FX.createScheduledDeal(c.manager, { total_stock: 10 });
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' WHERE id = :id", { replacements: { id: scheduled.id } });

  // 3) a payment whose answer was lost (mock unreachable at pay time) but which the mock DID approve
  const paying = await startHold(c.c2);
  const key = FX.nextKey('pay');
  mock.configure({ baseUrl: 'http://127.0.0.1:9', timeoutMs: 1000 });
  const payRes = await api('POST', `/reservations/${paying.reservation.id}/pay`, {
    cookie: c.c2, body: { card_number: '4242 4242 4242 4242' }, headers: { 'Idempotency-Key': key },
  });
  mock.reset();
  assert.equal(payRes.status, 202);
  const [payment] = await select('SELECT id, amount FROM payments WHERE reservation_id = :id', { id: paying.reservation.id });
  const created = await mock.createCharge({
    chargeKey: chargeKeyFor(paying.reservation.id, key), reservationId: paying.reservation.id,
    amount: payment.amount, cardNumber: '4242424242424242',
  });
  assert.equal(created.charge.status, 'approved');

  // Now "the worker starts": a fresh queue + worker running the REAL sweeps, exactly like worker/index.js does.
  const queue = newQueue('recovery');
  newWorker(queue, (job) => scheduler.processJob(job));
  await scheduler.registerSchedulers(queue);

  const done = await waitFor(async () => {
    const ok = (await statusOf(expiring.reservation.id)) === R.EXPIRED
      && (await FX.getDeal(scheduled.id)).status === 'LIVE'
      && (await statusOf(paying.reservation.id)) === R.CONFIRMED;
    return ok;
  }, { timeoutMs: 45000 });
  assert.ok(done, 'the restarted worker must catch up on everything that was due');

  assert.deepEqual(await stockOf(expiring.deal.id), [10, 0, 0]);
  assert.deepEqual(await ledgerTypes(expiring.reservation.id), ['reserve', 'expire'], 'released exactly once');
  assert.deepEqual(await stockOf(paying.deal.id), [9, 0, 1]);
  assert.deepEqual(await ledgerTypes(paying.reservation.id), ['reserve', 'confirm'], 'confirmed exactly once');
  assert.equal((await FX.getDeal(scheduled.id)).available_stock, 10, 'going live never touches stock');
  await FX.assertBalanced(c.admin, expiring.deal.id);
  await FX.assertBalanced(c.admin, paying.deal.id);
});

// ------------------------------------------------------------------ a crash in the middle of a job
test('CRASH inside a transaction: nothing is half-done, and the work is simply done later (exactly once)', async () => {
  const { deal, reservation } = await startHold(c.c1);
  await expireNow(reservation.id);

  // The "worker" releases the units and then dies before COMMIT (here: the code throws).
  await assert.rejects(
    sequelize.transaction(async (transaction) => {
      const locked = await stock.lockReservation(transaction, reservation.id);
      await releaseHold(transaction, locked, {
        toStatus: R.EXPIRED, entryType: LEDGER_TYPE.EXPIRE, reason: 'Hold expired', actorType: ACTOR_TYPE.SYSTEM, actorId: null,
      });
      throw new Error('simulated crash before COMMIT');
    }),
    /simulated crash/,
  );
  // PostgreSQL rolled everything back: status, event, counters and ledger are exactly as before.
  assert.equal(await statusOf(reservation.id), R.ACTIVE_HOLD);
  assert.deepEqual(await stockOf(deal.id), [9, 1, 0]);
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve']);

  // The next sweep does the job, and a repeated sweep does it zero more times.
  await expireDueHolds();
  await expireDueHolds();
  assert.equal(await statusOf(reservation.id), R.EXPIRED);
  assert.deepEqual(await stockOf(deal.id), [10, 0, 0]);
  assert.deepEqual(await ledgerTypes(reservation.id), ['reserve', 'expire']);
  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ leases and SKIP LOCKED
test('PAYMENT CLAIMS: parallel workers never get the same payment; a crashed worker\'s lease runs out by itself', async () => {
  const payments = [];
  for (let i = 0; i < 4; i += 1) {
    const { reservation } = await startHold(c.c1); // eslint-disable-line no-await-in-loop
    mock.configure({ baseUrl: 'http://127.0.0.1:9', timeoutMs: 1000 });
    const res = await api('POST', `/reservations/${reservation.id}/pay`, { // eslint-disable-line no-await-in-loop
      cookie: c.c1, body: { card_number: '4242424242424242' }, headers: { 'Idempotency-Key': FX.nextKey('pay') },
    });
    mock.reset();
    assert.equal(res.status, 202);
    const [p] = await select('SELECT id FROM payments WHERE reservation_id = :id', { id: reservation.id }); // eslint-disable-line no-await-in-loop
    payments.push(p.id);
  }
  await sequelize.query("UPDATE payments SET next_check_at = now() - interval '1 second' WHERE id IN (:payments)", { replacements: { payments } });

  // 8 "workers" claim at the same moment, each in its own transaction.
  const claims = await Promise.all(Array.from({ length: 8 }, () =>
    sequelize.transaction((transaction) => pay.claimDuePayment(transaction, 30))));
  const claimed = claims.filter(Boolean).map((row) => row.id);
  assert.ok(claimed.length >= 1);
  assert.equal(new Set(claimed).size, claimed.length, 'two workers must never claim the same payment');

  // A claimed payment is leased: it is not due again for ~30 s, so nobody else picks it up ...
  const [leased] = await select(
    "SELECT EXTRACT(EPOCH FROM (next_check_at - clock_timestamp())) AS lease FROM payments WHERE id = :id", { id: claimed[0] },
  );
  assert.ok(Number(leased.lease) > 20, `expected a lease of about 30 s, got ${leased.lease}`);
  const dueNow = () => select("SELECT count(*)::int AS n FROM payments WHERE id = :id AND next_check_at <= clock_timestamp()", { id: claimed[0] });
  assert.equal((await dueNow())[0].n, 0);

  // ... but if that worker crashed and never finished, the lease simply runs out and the payment is due again.
  await sequelize.query("UPDATE payments SET next_check_at = now() - interval '1 second' WHERE id = :id", { replacements: { id: claimed[0] } });
  assert.equal((await dueNow())[0].n, 1);
  const [still] = await select('SELECT status, resolved_at FROM payments WHERE id = :id', { id: claimed[0] });
  assert.equal(still.status, 'PENDING', 'claiming never changes the payment itself');
  assert.equal(still.resolved_at, null);
});
