'use strict';

// Shared helpers for the reservation and concurrency tests.
const assert = require('node:assert/strict');
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../../src/db/sequelize');
const { runDealTransitions } = require('../../src/worker/jobs/dealTransitions');
const { withRetry } = require('../../src/db/retry');
const { api } = require('./http');

const ACCOUNTS = {
  admin: { email: 'admin@dealdrop.test', password: 'Admin@12345' },
  manager: { email: 'manager@dealdrop.test', password: 'Manager@12345' },
};
const customerAccount = (n) => ({ email: `customer${String(n).padStart(2, '0')}@dealdrop.test`, password: 'Customer@12345' });

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const select = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });

async function loginAs({ email, password }) {
  const res = await api('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return res.cookie;
}

// The ledger is append-only (a trigger blocks DELETE), so test data can only be removed by
// switching that trigger off for a moment. This runs in ONE transaction: if anything fails,
// PostgreSQL rolls the ALTER TABLE back too and the trigger stays ON.
// Lock order matches the worker's (reservations first, then deals) so they cannot deadlock.
async function deleteTestDeals(titlePrefix) {
  await withRetry(() => sequelize.transaction(async (transaction) => {
    const q = (sql, replacements) => sequelize.query(sql, { transaction, replacements, type: QueryTypes.SELECT });
    const pattern = `${titlePrefix}%`;
    await q('SELECT r.id FROM reservations r JOIN deals d ON d.id = r.deal_id WHERE d.title LIKE :pattern ORDER BY r.id FOR UPDATE OF r', { pattern });
    const deals = await q('SELECT id FROM deals WHERE title LIKE :pattern ORDER BY id FOR UPDATE', { pattern });
    if (deals.length === 0) return;
    const ids = deals.map((d) => d.id);
    const exec = (sql) => sequelize.query(sql, { transaction, replacements: { ids } });

    await sequelize.query('ALTER TABLE ledger_entries DISABLE TRIGGER ledger_entries_append_only', { transaction });
    await exec('DELETE FROM ledger_entries WHERE deal_id IN (:ids)');
    await exec('DELETE FROM reservation_events WHERE reservation_id IN (SELECT id FROM reservations WHERE deal_id IN (:ids))');
    await exec('DELETE FROM waitlist_entries WHERE deal_id IN (:ids)');
    await exec('DELETE FROM payments WHERE reservation_id IN (SELECT id FROM reservations WHERE deal_id IN (:ids))');
    await exec('DELETE FROM reservations WHERE deal_id IN (:ids)');
    await exec('DELETE FROM deals WHERE id IN (:ids)');
    await sequelize.query('ALTER TABLE ledger_entries ENABLE TRIGGER ledger_entries_append_only', { transaction });
  }));
}

function createFixtures(titlePrefix) {
  const run = Date.now().toString(36);
  let counter = 0;

  const nextKey = (tag = 'k') => `rt-${run}-${tag}-${++counter}`;

  const reserve = (cookie, dealId, quantity, key = nextKey()) =>
    api('POST', `/deals/${dealId}/reservations`, { cookie, body: { quantity }, headers: { 'Idempotency-Key': key } });

  const getDeal = async (id) => (await select('SELECT * FROM deals WHERE id = :id', { id }))[0];
  const getReservation = async (id) => (await select('SELECT * FROM reservations WHERE id = :id', { id }))[0];

  async function createDraftDeal(cookie, overrides = {}) {
    const body = {
      title: `${titlePrefix} ${run}-${++counter}`,
      description: 'Reservation test deal',
      original_price: 100,
      deal_price: 60,
      total_stock: 10,
      go_live_at: iso(DAY),
      ends_at: iso(2 * DAY),
      per_customer_limit: 2,
      hold_minutes: 10,
      ...overrides,
    };
    const res = await api('POST', '/deals', { cookie, body });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.deal;
  }

  async function createScheduledDeal(cookie, overrides) {
    const deal = await createDraftDeal(cookie, overrides);
    const res = await api('POST', `/deals/${deal.id}/schedule`, { cookie });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return res.body.deal;
  }

  // A LIVE deal: create -> schedule -> move its window to "started an hour ago" -> let the sweep run.
  async function createLiveDeal(cookie, overrides) {
    const deal = await createScheduledDeal(cookie, overrides);
    await sequelize.query(
      "UPDATE deals SET go_live_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' WHERE id = :id",
      { replacements: { id: deal.id } },
    );
    await runDealTransitions();
    const row = await getDeal(deal.id);
    assert.equal(row.status, 'LIVE');
    return row;
  }

  async function assertBalanced(adminCookie, dealId) {
    const res = await api('GET', `/reports/reconciliation?deal_id=${dealId}`, { cookie: adminCookie });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 1);
    assert.deepEqual(res.body.data[0].differences, [], `deal ${dealId} does not reconcile`);
    assert.equal(res.body.balanced, true);
  }

  async function cleanup() {
    await deleteTestDeals(titlePrefix);
    await sequelize.query(`DELETE FROM idempotency_keys WHERE "key" LIKE 'rt-${run}-%'`);
  }

  return { run, nextKey, reserve, getDeal, getReservation, createDraftDeal, createScheduledDeal, createLiveDeal, assertBalanced, cleanup };
}

module.exports = { ACCOUNTS, customerAccount, DAY, iso, select, loginAs, deleteTestDeals, createFixtures };
