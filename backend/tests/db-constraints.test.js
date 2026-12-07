'use strict';

// Phase 2 test: proves the DATABASE (not our code) enforces the rules.
// Every "bad" statement runs inside a transaction that is always rolled back,
// so the tests never change your data. Run:  npm test   (inside the api container)

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { QueryTypes } = require('sequelize');
const models = require('../src/models');

const { sequelize } = models;

const TITLES = {
  scheduled: 'Noise-Cancelling Headphones - 60% off',
  live: 'Smart Fitness Watch - 40% off',
  soldOut: 'Limited Edition Sneakers - 50% off',
};

const select = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

const ctx = {};

before(async () => {
  const [manager] = await select("SELECT id FROM users WHERE email = 'manager@dealdrop.test'");
  const [customer] = await select("SELECT id FROM users WHERE email = 'customer01@dealdrop.test'");
  assert.ok(manager && customer, 'seed users are missing: run the seeders first');
  ctx.manager = manager.id;
  ctx.customer = customer.id;
});

after(async () => {
  await sequelize.close();
});

// Runs the statements in order inside ONE transaction, always rolls back.
// Returns the error thrown by the database (or null if everything succeeded).
async function runInRolledBackTx(statements) {
  const transaction = await sequelize.transaction();
  let error = null;
  try {
    for (const sql of statements) {
      // eslint-disable-next-line no-await-in-loop
      await sequelize.query(sql, { transaction, replacements: ctx });
    }
  } catch (err) {
    error = err;
  } finally {
    await transaction.rollback();
  }
  return error;
}

async function expectDbError(statements, pattern) {
  const error = await runInRolledBackTx(statements);
  assert.ok(error, 'the database should have rejected this, but it accepted it');
  const text = `${error.message} ${(error.original && error.original.message) || ''} ${(error.original && error.original.constraint) || ''}`;
  assert.match(text, pattern);
}

// A throw-away deal that exists only inside the rolled-back transaction.
const NEW_DEAL = `INSERT INTO deals (created_by, title, original_price, deal_price, starting_stock, total_stock, available_stock, go_live_at, ends_at)
  VALUES (:manager, 'TEST ONLY deal', 100, 50, 10, 10, 10, now() + interval '1 day', now() + interval '2 days')`;
const TEST_DEAL_ID = "(SELECT id FROM deals WHERE title = 'TEST ONLY deal')";
const NEW_RESERVATION = `INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at)
  VALUES (${TEST_DEAL_ID}, :customer, 1, 'ACTIVE_HOLD', now() + interval '10 minutes')`;
const TEST_RESERVATION_ID = `(SELECT id FROM reservations WHERE deal_id = ${TEST_DEAL_ID})`;
const payment = (key, status, last4 = '4242', amount = 50) => `INSERT INTO payments (reservation_id, charge_key, amount, card_last4, status)
  VALUES (${TEST_RESERVATION_ID}, '${key}', ${amount}, '${last4}', '${status}')`;
const ledger = (type, a, h, s, actorType = 'system', actorId = 'NULL') => `INSERT INTO ledger_entries
  (deal_id, entry_type, delta_available, delta_held, delta_sold, actor_type, actor_id, reason)
  VALUES (${TEST_DEAL_ID}, '${type}', ${a}, ${h}, ${s}, '${actorType}', ${actorId}, 'test')`;

// ---------------------------------------------------------------- control
test('control: valid rows ARE accepted (so failures below come from constraints, not typos)', async () => {
  const error = await runInRolledBackTx([
    NEW_DEAL,
    NEW_RESERVATION,
    payment('test-key-ok', 'PENDING'),
    ledger('reserve', -1, 1, 0, 'user', ':customer'),
    ledger('confirm', 0, -1, 1),
    ledger('expire', 1, -1, 0),
  ]);
  assert.equal(error, null, error && error.message);
});

// ---------------------------------------------------------------- users
test('users: duplicate email rejected', () =>
  expectDbError([`INSERT INTO users (name, email, password_hash, role) VALUES ('X', 'admin@dealdrop.test', 'h', 'customer')`], /users_email_unique/));

test('users: upper-case email rejected', () =>
  expectDbError([`INSERT INTO users (name, email, password_hash, role) VALUES ('X', 'Upper@Example.com', 'h', 'customer')`], /users_email_lowercase/));

test('users: unknown role rejected', () =>
  expectDbError([`INSERT INTO users (name, email, password_hash, role) VALUES ('X', 'x@example.com', 'h', 'superuser')`], /users_role_valid/));

// ---------------------------------------------------------------- deals
test('deals: negative stock counter rejected', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET available_stock = -1, sold_stock = sold_stock + available_stock + 1 WHERE title = 'TEST ONLY deal'"], /deals_stock_non_negative/));

test('deals: available + held + sold must equal total', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET held_stock = held_stock + 1 WHERE title = 'TEST ONLY deal'"], /deals_stock_invariant/));

test('deals: go_live_at must be before ends_at', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET ends_at = go_live_at WHERE title = 'TEST ONLY deal'"], /deals_time_order/));

test('deals: unknown status rejected', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET status = 'PAUSED' WHERE title = 'TEST ONLY deal'"], /deals_status_valid/));

test('deals: deal price above original price rejected', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET deal_price = 150 WHERE title = 'TEST ONLY deal'"], /deals_price_not_above_original/));

test('deals: per-customer limit of 0 rejected', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET per_customer_limit = 0 WHERE title = 'TEST ONLY deal'"], /deals_limit_positive/));

test('deals: SOLD_OUT with stock left rejected', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET status = 'SOLD_OUT' WHERE title = 'TEST ONLY deal'"], /deals_sold_out_means_zero/));

test('deals: LIVE with zero available stock rejected', () =>
  expectDbError([NEW_DEAL, "UPDATE deals SET status = 'LIVE', available_stock = 0, sold_stock = 10 WHERE title = 'TEST ONLY deal'"], /deals_live_means_stock/));

// ---------------------------------------------------------------- reservations
test('reservations: quantity 0 rejected', () =>
  expectDbError([NEW_DEAL, `INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at)
    VALUES (${TEST_DEAL_ID}, :customer, 0, 'ACTIVE_HOLD', now() + interval '10 minutes')`], /reservations_quantity_positive/));

test('reservations: unknown status rejected', () =>
  expectDbError([NEW_DEAL, `INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at)
    VALUES (${TEST_DEAL_ID}, :customer, 1, 'HELD', now() + interval '10 minutes')`], /reservations_status_valid/));

// ---------------------------------------------------------------- payments
test('payments: two PENDING payments for one reservation rejected (partial unique index)', () =>
  expectDbError([NEW_DEAL, NEW_RESERVATION, payment('test-key-1', 'PENDING'), payment('test-key-2', 'PENDING')], /payments_one_pending_per_reservation/));

test('payments: a second payment is fine once the first is resolved', async () => {
  const error = await runInRolledBackTx([NEW_DEAL, NEW_RESERVATION, payment('test-key-1', 'DECLINED'), payment('test-key-2', 'PENDING')]);
  assert.equal(error, null, error && error.message);
});

test('payments: duplicate charge_key rejected', () =>
  expectDbError([NEW_DEAL, NEW_RESERVATION, payment('test-key-1', 'DECLINED'), payment('test-key-1', 'DECLINED')], /payments_charge_key_unique/));

test('payments: a full 16-digit card number cannot be stored', () =>
  expectDbError([NEW_DEAL, NEW_RESERVATION, payment('test-key-1', 'PENDING', '4242424242424242')], /too long/));

test('payments: card_last4 must be 4 digits', () =>
  expectDbError([NEW_DEAL, NEW_RESERVATION, payment('test-key-1', 'PENDING', 'abcd')], /payments_card_last4_format/));

test('payments: amount must be positive', () =>
  expectDbError([NEW_DEAL, NEW_RESERVATION, payment('test-key-1', 'PENDING', '4242', 0)], /payments_amount_positive/));

// ---------------------------------------------------------------- ledger
test('ledger: UPDATE is blocked (append-only trigger)', () =>
  expectDbError(["UPDATE ledger_entries SET reason = 'tampered' WHERE id = (SELECT min(id) FROM ledger_entries)"], /append-only/));

test('ledger: DELETE is blocked (append-only trigger)', () =>
  expectDbError(['DELETE FROM ledger_entries WHERE id = (SELECT min(id) FROM ledger_entries)'], /append-only/));

test('ledger: deltas must add up to zero', () =>
  expectDbError([NEW_DEAL, ledger('reserve', -1, 2, 0)], /ledger_deltas_balance/));

test('ledger: entry shape must match its type', () =>
  expectDbError([NEW_DEAL, ledger('reserve', 1, -1, 0)], /ledger_entry_shape_valid/));

test('ledger: "user" entry must name the user', () =>
  expectDbError([NEW_DEAL, ledger('reserve', -1, 1, 0, 'user', 'NULL')], /ledger_actor_consistent/));

// ---------------------------------------------------------------- idempotency
const idem = (status = 'PROCESSING') => `INSERT INTO idempotency_keys (user_id, endpoint, "key", request_hash, status)
  VALUES (:customer, 'reserve', 'same-key', '${'a'.repeat(64)}', '${status}')`;

test('idempotency: same user + endpoint + key cannot be inserted twice', () =>
  expectDbError([idem(), idem()], /idempotency_keys_unique/));

test('idempotency: COMPLETED needs a stored response', () =>
  expectDbError([idem('COMPLETED')], /idempotency_completed_has_response/));

// ---------------------------------------------------------------- seed data
test('seed: 1 admin, 1 deal manager, 50 customers; passwords are bcrypt hashes', async () => {
  const rows = await select('SELECT role, count(*)::int AS n FROM users GROUP BY role');
  const byRole = Object.fromEntries(rows.map((r) => [r.role, r.n]));
  assert.equal(byRole.admin, 1);
  assert.equal(byRole.deal_manager, 1);
  // Count only the 50 SEEDED customers (customer01..customer50). Other accounts, such as the
  // load-test customers (load-NNNN@loadtest...), may legitimately exist in a development database.
  const [seeded] = await select("SELECT count(*)::int AS n FROM users WHERE role = 'customer' AND email ~ '^customer[0-9]{2}@dealdrop\\.test$'");
  assert.equal(seeded.n, 50);

  const admin = await models.User.unscoped().findOne({ where: { email: 'admin@dealdrop.test' } });
  assert.ok(admin.password_hash.startsWith('$2'), 'password must be a bcrypt hash');
  assert.equal(await bcrypt.compare('Admin@12345', admin.password_hash), true);
});

test('seed: three deals - one SCHEDULED, one LIVE, one SOLD_OUT', async () => {
  const rows = await select('SELECT title, status, go_live_at > clock_timestamp() AS not_started_yet FROM deals WHERE title IN (:a, :b, :c)', {
    a: TITLES.scheduled, b: TITLES.live, c: TITLES.soldOut,
  });
  const byTitle = Object.fromEntries(rows.map((r) => [r.title, r]));
  // The seeded "scheduled" deal goes live ONE DAY after seeding. If this database is older than
  // that, the worker has (correctly) moved it on, so the test only requires SCHEDULED while its
  // go-live time is still in the future.
  const scheduled = byTitle[TITLES.scheduled];
  if (scheduled.not_started_yet) assert.equal(scheduled.status, 'SCHEDULED');
  else assert.ok(['LIVE', 'SOLD_OUT', 'ENDED'].includes(scheduled.status), `unexpected status ${scheduled.status}`);
  // The LIVE and SOLD_OUT demo deals can also have moved on once they are older than 7 days, so
  // they are only checked while they are fresh enough to still be inside their window.
  assert.equal(byTitle[TITLES.live].status, 'LIVE');
  assert.equal(byTitle[TITLES.soldOut].status, 'SOLD_OUT');
});

test('seed: every deal satisfies available + held + sold = total', async () => {
  const [row] = await select('SELECT count(*)::int AS bad FROM deals WHERE available_stock + held_stock + sold_stock <> total_stock');
  assert.equal(row.bad, 0);
});

test('seed: the sold-out deal reconciles against its ledger', async () => {
  const [r] = await select(`
    SELECT d.available_stock, d.held_stock, d.sold_stock,
           d.starting_stock + COALESCE(SUM(l.delta_available), 0) AS ledger_available,
           COALESCE(SUM(l.delta_held), 0) AS ledger_held,
           COALESCE(SUM(l.delta_sold), 0) AS ledger_sold,
           (SELECT COALESCE(SUM(quantity), 0) FROM reservations
              WHERE deal_id = d.id AND status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING')) AS reservations_held,
           (SELECT COALESCE(SUM(quantity), 0) FROM reservations
              WHERE deal_id = d.id AND status = 'CONFIRMED') AS reservations_sold
    FROM deals d LEFT JOIN ledger_entries l ON l.deal_id = d.id
    WHERE d.title = :title GROUP BY d.id`, { title: TITLES.soldOut });
  assert.equal(Number(r.ledger_available), r.available_stock);
  assert.equal(Number(r.ledger_held), r.held_stock);
  assert.equal(Number(r.ledger_sold), r.sold_stock);
  assert.equal(Number(r.reservations_held), r.held_stock);
  assert.equal(Number(r.reservations_sold), r.sold_stock);
});

// ---------------------------------------------------------------- models
test('models: default scope hides password_hash; unscoped() exposes it', async () => {
  const hidden = await models.User.findOne({ where: { email: 'admin@dealdrop.test' } });
  assert.equal(hidden.password_hash, undefined);
  const visible = await models.User.unscoped().findOne({ where: { email: 'admin@dealdrop.test' } });
  assert.ok(visible.password_hash.startsWith('$2'));
});

test('models: associations match the database (joins work)', async () => {
  const live = await models.Deal.findOne({
    where: { title: TITLES.live },
    include: [{ model: models.User, as: 'creator' }],
  });
  assert.equal(live.status, 'LIVE');
  assert.equal(live.creator.email, 'manager@dealdrop.test');

  const soldOut = await models.Deal.findOne({ where: { title: TITLES.soldOut } });
  const reservations = await models.Reservation.findAll({
    where: { deal_id: soldOut.id },
    order: [['id', 'ASC']],
    include: [
      { model: models.Deal, as: 'deal' },
      { model: models.ReservationEvent, as: 'events' },
      { model: models.Payment, as: 'payments' },
      { model: models.LedgerEntry, as: 'ledger_entries' },
    ],
  });
  assert.equal(reservations.length, 5);
  const first = reservations[0];
  assert.equal(first.status, 'CONFIRMED');
  assert.equal(first.deal.title, TITLES.soldOut);
  assert.equal(first.events.length, 3);
  assert.equal(first.payments.length, 1);
  assert.equal(first.payments[0].card_last4, '4242');
  assert.equal(first.ledger_entries.length, 2);
});
