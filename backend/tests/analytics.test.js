'use strict';

// Batch 18 test: staff analytics over real HTTP and a real PostgreSQL (run inside the api container).
// One deal is driven through a known story with the real API, then every number is checked.
// Test deals are titled "ATEST-DEAL ...".

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { sequelize } = require('../src/db/sequelize');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');
const { expireDueHolds } = require('../src/services/reservationService');

const FX = createFixtures('ATEST-DEAL');
const startedAt = new Date(Date.now() - 2000);
const RUN = Date.now().toString(36);
const PASSWORD = 'Test-pass-123';
const CARD_OK = '4242 4242 4242 4242';
const CARD_DECLINED = '4000 0000 0000 0002';
const c = {};
const story = {};

const pay = (cookie, id, card) => api('POST', `/reservations/${id}/pay`, { cookie, body: { card_number: card }, headers: { 'Idempotency-Key': FX.nextKey('pay') } });
const cancel = (cookie, id) => api('POST', `/reservations/${id}/cancel`, { cookie });
const join = (cookie, dealId) => api('POST', `/deals/${dealId}/waitlist`, { cookie, headers: { 'Idempotency-Key': FX.nextKey('w') } });
const accept = (cookie, id) => api('POST', `/reservations/${id}/accept-offer`, { cookie, headers: { 'Idempotency-Key': FX.nextKey('a') } });
const expireNow = (id) => sequelize.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id } });
const one = (cookie, dealId, qs = '') => api('GET', `/deals/${dealId}/analytics${qs}`, { cookie });
const list = (cookie, qs = '') => api('GET', `/analytics/deals${qs}`, { cookie });
const hoursFromNow = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  for (let n = 1; n <= 8; n += 1) c[n] = await loginAs(customerAccount(n)); // eslint-disable-line no-await-in-loop

  const email = `analytics-mgr2-${RUN}@analytics-test.local`;
  const created = await api('POST', '/users', { cookie: c.admin, body: { name: 'Other Manager', email, password: PASSWORD, role: 'deal_manager' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  c.otherManager = await loginAs({ email, password: PASSWORD });

  // The story. A deal with 6 units, limit 3 per customer.
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 6, per_customer_limit: 3 });
  story.dealId = deal.id;
  const reserve = async (n, quantity) => {
    const res = await FX.reserve(c[n], deal.id, quantity);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.reservation.id;
  };
  const r1 = await reserve(1, 1);
  const r2 = await reserve(2, 1);
  const r3 = await reserve(3, 1);
  const r4 = await reserve(4, 1);
  const r5 = await reserve(5, 2); // 1+1+1+1+2 = 6: the last unit is gone here -> SOLD_OUT
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');
  story.soldOutAt = (await select("SELECT created_at FROM ledger_entries WHERE reservation_id = :id AND entry_type = 'reserve'", { id: r5 }))[0].created_at;

  assert.equal((await pay(c[1], r1, CARD_OK)).status, 200);             // r1 CONFIRMED (1 approved payment)
  await pay(c[4], r4, CARD_DECLINED);                                    // 1 declined payment, the hold stays
  assert.equal((await pay(c[4], r4, CARD_OK)).status, 200);             // r4 CONFIRMED (a retry = a second attempt)

  assert.equal((await join(c[6], deal.id)).status, 201);                 // two waiters, in this order
  assert.equal((await join(c[7], deal.id)).status, 201);

  assert.equal((await cancel(c[2], r2)).status, 200);                    // r2 CANCELLED -> the unit is OFFERED to customer 6
  const offer6 = (await select("SELECT id FROM reservations WHERE deal_id = :id AND status = 'OFFERED'", { id: deal.id }))[0];
  assert.equal((await accept(c[6], offer6.id)).status, 200);             // customer 6 accepts: a real hold (open, unpaid)

  await expireNow(r3);                                                   // r3 EXPIRED -> the unit is OFFERED to customer 7
  await expireDueHolds();
  const offer7 = (await select("SELECT id FROM reservations WHERE deal_id = :id AND status = 'OFFERED'", { id: deal.id }))[0];
  assert.ok(offer7, 'customer 7 must have an offer');
  await expireNow(offer7.id);                                            // customer 7 misses the offer: it is NOT an expired hold
  await expireDueHolds();
  story.r5 = r5;
});

after(async () => {
  await FX.cleanup();
  await sequelize.query("DELETE FROM users WHERE email LIKE '%@analytics-test.local'");
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

test('one deal: every metric matches the story', async () => {
  const res = await one(c.manager, story.dealId);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const a = res.body.analytics;
  assert.equal(a.deal.id, story.dealId);
  assert.deepEqual(a.stock, { available: 1, held: 3, sold: 2 }); // r5 (2) + customer 6's hold (1) held; r1 + r4 sold; customer 7's unit is public again

  // holds that ended: r1 + r4 confirmed, r2 cancelled, r3 expired. Open: r5 and customer 6's accepted offer.
  // Customer 7's missed OFFER is not a hold, so it is not an "expired hold".
  assert.deepEqual(a.reservations, { confirmed: 2, cancelled: 1, expired: 1, open: 2, finished: 4, conversion_rate: 0.5, expired_rate: 0.25 });

  // attempts: approved r1, declined r4, approved r4 (the retry)
  assert.deepEqual(a.payments, { approved: 2, declined: 1, abandoned: 0, refunded: 0, pending: 0, attempts: 3, failure_rate: 0.3333 });

  assert.deepEqual(a.waitlist, { joined: 2, accepted: 1, missed: 1, cancelled: 0, closed: 0, waiting: 0, offered: 0, decided: 2, conversion_rate: 0.5 });

  // time to sell out: the reserve that took the last unit, minus go-live (the fixture sets go-live to "1 hour ago")
  assert.equal(new Date(a.time_to_sell_out.sold_out_at).getTime(), new Date(story.soldOutAt).getTime());
  assert.ok(a.time_to_sell_out.seconds >= 3600 && a.time_to_sell_out.seconds < 3700, `seconds = ${a.time_to_sell_out.seconds}`);

  assert.ok(res.body.basis.payment_failure_rate.includes('declined + abandoned'));
  assert.deepEqual(res.body.range, { from: null, to: null });
});

test('date range: events are filtered by their own date; time to sell out is not filtered', async () => {
  // the whole story happened a moment ago
  const inside = await one(c.admin, story.dealId, `?from=${encodeURIComponent(hoursFromNow(-1))}&to=${encodeURIComponent(hoursFromNow(1))}`);
  assert.equal(inside.status, 200);
  assert.equal(inside.body.analytics.reservations.finished, 4);
  assert.equal(inside.body.analytics.payments.attempts, 3);

  // a range in the future (and one in the past, before any reservation): no events -> null rates, not 0%
  for (const qs of [`?from=${encodeURIComponent(hoursFromNow(24))}&to=${encodeURIComponent(hoursFromNow(48))}`,
    `?from=${encodeURIComponent(hoursFromNow(-48))}&to=${encodeURIComponent(hoursFromNow(-24))}`]) {
    const empty = await one(c.admin, story.dealId, qs);
    assert.equal(empty.status, 200);
    const a = empty.body.analytics;
    assert.equal(a.reservations.finished, 0);
    assert.equal(a.reservations.conversion_rate, null);
    assert.equal(a.payments.failure_rate, null);
    assert.equal(a.waitlist.conversion_rate, null);
    assert.ok(a.time_to_sell_out.seconds >= 3600, 'time to sell out ignores the range');
    assert.deepEqual(a.stock, { available: 1, held: 3, sold: 2 }, 'stock is the current state, not a period');
  }

  // "to" is not included: a range that ends exactly now-ish and starts in the past still works; an empty range is refused
  assert.equal((await one(c.admin, story.dealId, '?from=2026-12-02&to=2026-12-02')).status, 400);
});

test('a deal that never sold out has no sell-out time (null, not 0), and a deal without events has null rates', async () => {
  const quiet = await FX.createLiveDeal(c.manager, { total_stock: 5, per_customer_limit: 2 });
  const res = await one(c.manager, quiet.id);
  assert.equal(res.status, 200);
  const a = res.body.analytics;
  assert.deepEqual(a.time_to_sell_out, { sold_out_at: null, seconds: null });
  assert.equal(a.reservations.conversion_rate, null);
  assert.equal(a.payments.failure_rate, null);
  assert.equal(a.waitlist.conversion_rate, null);
  assert.equal(a.reservations.finished, 0);
});

test('list: staff see their deals, summary adds up, deals are filtered by go-live time', async () => {
  const range = `from=${encodeURIComponent(hoursFromNow(-3))}&to=${encodeURIComponent(hoursFromNow(1))}&page_size=100`;
  const admin = await list(c.admin, `?${range}`);
  assert.equal(admin.status, 200, JSON.stringify(admin.body));
  const row = admin.body.data.find((d) => d.deal.id === story.dealId);
  assert.ok(row, 'the admin sees the deal (it went live 1 hour ago)');
  assert.equal(row.reservations.finished, 4);
  assert.equal(row.payments.attempts, 3);

  // the summary is computed over ALL matching deals: it equals the sum of the rows when everything is on one page
  assert.ok(admin.body.total <= 100, 'this check needs one page');
  const sum = (pick) => admin.body.data.reduce((t, d) => t + pick(d), 0);
  assert.equal(admin.body.summary.deals, admin.body.total);
  assert.equal(admin.body.summary.reservations.confirmed, sum((d) => d.reservations.confirmed));
  assert.equal(admin.body.summary.payments.attempts, sum((d) => d.payments.attempts));
  assert.equal(admin.body.summary.waitlist.joined, sum((d) => d.waitlist.joined));

  // go-live filter: a window that does not contain "1 hour ago" does not list the deal
  const later = await list(c.admin, `?from=${encodeURIComponent(hoursFromNow(24))}&to=${encodeURIComponent(hoursFromNow(48))}&page_size=100`);
  assert.equal(later.status, 200);
  assert.equal(later.body.data.some((d) => d.deal.id === story.dealId), false);

  // paging
  const paged = await list(c.admin, `?${range.replace('page_size=100', 'page_size=1')}&page=1`);
  assert.equal(paged.body.data.length, 1);
  assert.equal(paged.body.page_size, 1);
  assert.equal(paged.body.total, admin.body.total);
});

test('permissions: a manager sees only their own deals, other staff get 403, customers get 403, anonymous gets 401', async () => {
  const range = `?from=${encodeURIComponent(hoursFromNow(-3))}&to=${encodeURIComponent(hoursFromNow(1))}&page_size=100`;

  const mine = await list(c.manager, range);
  assert.equal(mine.status, 200);
  assert.ok(mine.body.data.some((d) => d.deal.id === story.dealId));

  const theirs = await list(c.otherManager, range);
  assert.equal(theirs.status, 200);
  assert.equal(theirs.body.data.some((d) => d.deal.id === story.dealId), false, "another manager's deals are not listed");
  assert.equal(theirs.body.summary.reservations.confirmed, 0, "and are not in the manager's totals either");

  assert.equal((await one(c.otherManager, story.dealId)).status, 403, 'wrong owner');
  assert.equal((await one(c.admin, story.dealId)).status, 200, 'admin sees any deal');
  assert.equal((await one(c.manager, 2000000000)).status, 404, 'unknown deal');

  for (const n of [1, 6]) {
    assert.equal((await list(c[n])).status, 403, 'wrong role: customer on the list');
    assert.equal((await one(c[n], story.dealId)).status, 403, 'wrong role: customer on one deal');
  }
  assert.equal((await api('GET', '/analytics/deals')).status, 401);
  assert.equal((await api('GET', `/deals/${story.dealId}/analytics`)).status, 401);
});

test('drafts: not in the list; another manager cannot even see that a draft exists', async () => {
  const draft = await FX.createDraftDeal(c.manager);
  const ownList = await list(c.manager, '?page_size=100');
  assert.equal(ownList.body.data.some((d) => d.deal.id === draft.id), false, 'drafts have no activity: they are left out of the list');
  assert.equal((await one(c.manager, draft.id)).status, 200, 'the owner can open it (everything empty)');
  assert.equal((await one(c.otherManager, draft.id)).status, 404, 'a draft of another manager: 404, same as GET /deals/:id');
});

test('validation: bad dates and an inverted range are 400', async () => {
  for (const qs of ['?from=yesterday', '?from=2026-12-05&to=2026-12-01', '?to=2026-12-01T10:00:00', '?page=0', '?page_size=101']) {
    const res = await list(c.admin, qs);
    assert.equal(res.status, 400, `${qs} must be refused`);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal((await one(c.admin, story.dealId, '?from=nope')).status, 400);
  assert.equal((await one(c.admin, 'abc')).status, 400);
  // a plain date and a full time with an offset are both fine
  assert.equal((await list(c.admin, '?from=2026-01-01&to=2030-01-01T00:00:00%2B05:00&page_size=1')).status, 200);
});

test('analytics only reads: the ledger still reconciles and nothing changed', async () => {
  const before = await select('SELECT count(*)::int AS n FROM ledger_entries WHERE deal_id = :id', { id: story.dealId });
  await one(c.admin, story.dealId);
  await list(c.admin);
  const afterRows = await select('SELECT count(*)::int AS n FROM ledger_entries WHERE deal_id = :id', { id: story.dealId });
  assert.deepEqual(afterRows, before);
  await FX.assertBalanced(c.admin, story.dealId);
});
