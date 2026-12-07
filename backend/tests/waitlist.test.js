'use strict';

// Batch 13 test: join / leave / view the waitlist over real HTTP and a real PostgreSQL.
// (Offers, accept, decline and expiry are tested in waitlistOffers.test.js.) Test deals are titled "WTEST-DEAL ...".

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../src/db/sequelize');
const waitlistSql = require('../sql/waitlist.sql');
const { startServer, stopServer, api } = require('./helpers/http');
const { ACCOUNTS, customerAccount, select, loginAs, createFixtures } = require('./helpers/fixtures');

const FX = createFixtures('WTEST-DEAL');
const PASSWORD = 'Test-pass-123';
const startedAt = new Date(Date.now() - 2000);
const c = {}; // cookies and ids; c[1] .. c[12] are customers

const join = (cookie, dealId, key = FX.nextKey('w')) =>
  api('POST', `/deals/${dealId}/waitlist`, { cookie, headers: { 'Idempotency-Key': key } });
const leave = (cookie, dealId, key = FX.nextKey('l')) =>
  api('DELETE', `/deals/${dealId}/waitlist`, { cookie, headers: { 'Idempotency-Key': key } });
const view = (cookie, dealId) => api('GET', `/deals/${dealId}/waitlist`, { cookie });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// true if the promise has NOT settled after `ms` (used to prove that a request is really waiting on a lock)
async function stillWaiting(promise, ms = 600) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await sleep(ms);
  return !settled;
}
const rows = (dealId) => select('SELECT * FROM waitlist_entries WHERE deal_id = :dealId ORDER BY id', { dealId });

// A SOLD_OUT deal: 2 units, limit 2. Customers 1 and 2 each hold one unit (so each could still join).
async function soldOutDeal(overrides = {}) {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 2, per_customer_limit: 2, ...overrides });
  assert.equal((await FX.reserve(c[1], deal.id, 1)).status, 201);
  assert.equal((await FX.reserve(c[2], deal.id, 1)).status, 201);
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');
  return deal;
}

before(async () => {
  await startServer();
  c.admin = await loginAs(ACCOUNTS.admin);
  c.manager = await loginAs(ACCOUNTS.manager);
  for (let n = 1; n <= 12; n += 1) c[n] = await loginAs(customerAccount(n)); // eslint-disable-line no-await-in-loop
  c.managerId = (await api('GET', '/auth/me', { cookie: c.manager })).body.user.id;

  const email = `wtest-mgr-${FX.run}@wtest.local`;
  const created = await api('POST', '/users', {
    cookie: c.admin, body: { name: 'Other Manager', email, password: PASSWORD, role: 'deal_manager' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  c.otherManager = await loginAs({ email, password: PASSWORD });
});

after(async () => {
  await FX.cleanup();
  await sequelize.query("DELETE FROM users WHERE email LIKE '%@wtest.local'");
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

// ------------------------------------------------------------------ join: happy path and replay
test('join: a customer joins a sold-out deal (first in line), and the same key replays the same answer', async () => {
  const deal = await soldOutDeal();
  const key = FX.nextKey('w');
  const first = await join(c[3], deal.id, key);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.entry.status, 'WAITING');
  assert.equal(first.body.entry.position, 1);
  assert.equal(first.body.entry.deal_id, deal.id);
  assert.equal(first.body.queue_length, 1);
  assert.equal(first.headers.get('idempotent-replayed'), null);

  const replay = await join(c[3], deal.id, key);
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal(replay.body.entry.id, first.body.entry.id);
  assert.equal((await rows(deal.id)).length, 1, 'a replay must not create a second entry');

  // same key, different deal -> a different request
  const other = await soldOutDeal();
  const clash = await join(c[3], other.id, key);
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error.code, 'IDEMPOTENCY_CONFLICT');
});

// ------------------------------------------------------------------ join: refusals
test('join: refused when stock is available, deal not live, draft, wrong role, no key, no login, unknown deal', async () => {
  const live = await FX.createLiveDeal(c.manager, { total_stock: 5 });
  const stockAvailable = await join(c[3], live.id);
  assert.equal(stockAvailable.status, 409);
  assert.equal(stockAvailable.body.error.code, 'STOCK_AVAILABLE');

  const scheduled = await FX.createScheduledDeal(c.manager);
  assert.equal((await join(c[3], scheduled.id)).body.error.code, 'DEAL_NOT_LIVE');

  const draft = await FX.createDraftDeal(c.manager);
  assert.equal((await join(c[3], draft.id)).status, 404, 'a draft does not exist for customers');

  const soldOut = await soldOutDeal();
  for (const cookie of [c.admin, c.manager]) {
    const res = await join(cookie, soldOut.id);
    assert.equal(res.status, 403, 'staff may never join a waitlist');
    assert.equal(res.body.error.code, 'FORBIDDEN');
  }
  const noKey = await api('POST', `/deals/${soldOut.id}/waitlist`, { cookie: c[3] });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  assert.equal((await join(undefined, soldOut.id)).status, 401);
  assert.equal((await join(c[3], 2000000000)).status, 404);
  assert.equal((await rows(soldOut.id)).length, 0, 'every refusal leaves the queue untouched');
});

test('join: a deal whose end time has passed is refused even before the sweep ends it', async () => {
  const deal = await soldOutDeal();
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: deal.id } });
  const res = await join(c[3], deal.id);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'DEAL_NOT_LIVE');
});

test('join: a customer cannot join twice (even with a different key), and the database holds one active entry', async () => {
  const deal = await soldOutDeal();
  assert.equal((await join(c[3], deal.id)).status, 201);
  const again = await join(c[3], deal.id);
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'ALREADY_WAITLISTED');
  assert.equal((await rows(deal.id)).length, 1);

  // the unique index is the real guard: the database itself refuses a second active entry
  const [{ id: userId }] = await select('SELECT id FROM users WHERE email = :e', { e: customerAccount(3).email });
  await assert.rejects(
    sequelize.query('INSERT INTO waitlist_entries (deal_id, user_id) VALUES (:dealId, :userId)', { replacements: { dealId: deal.id, userId } }),
    // Sequelize hides the index name in its message ("Validation error"); the PostgreSQL error keeps it
    (err) => err.name === 'SequelizeUniqueConstraintError' && err.parent.constraint === 'waitlist_one_active_per_user_deal',
  );
});

test('join: refused when holds + purchases already reach the per-customer limit (LIMIT_REACHED)', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 2, per_customer_limit: 2 });
  assert.equal((await FX.reserve(c[1], deal.id, 2)).status, 201); // customer 1 now holds 2 = the limit, deal is sold out
  const res = await join(c[1], deal.id);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'LIMIT_REACHED');
  assert.deepEqual(res.body.error.details, [{ limit: 2, already_reserved: 2, requested: 1 }]);
  assert.equal((await rows(deal.id)).length, 0);
});

test('limit: an OFFERED reservation counts towards the per-customer limit (the database accepts the new status)', async () => {
  const deal = await FX.createLiveDeal(c.manager, { total_stock: 10, per_customer_limit: 2 });
  const [{ id: userId }] = await select('SELECT id FROM users WHERE email = :e', { e: customerAccount(4).email });
  await sequelize.query(
    `INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at)
     VALUES (:dealId, :userId, 2, 'OFFERED', now() + interval '5 minutes')`,
    { replacements: { dealId: deal.id, userId } },
  );
  const res = await FX.reserve(c[4], deal.id, 1);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'LIMIT_REACHED');
  assert.equal(res.body.error.details[0].already_reserved, 2);
});

// ------------------------------------------------------------------ order, leave, rejoin
test('FIFO: positions follow the order of joining; leaving closes the gap; rejoining goes to the END', async () => {
  const deal = await soldOutDeal();
  const e3 = (await join(c[3], deal.id)).body.entry;
  const e4 = (await join(c[4], deal.id)).body.entry;
  const e5 = (await join(c[5], deal.id)).body.entry;
  assert.deepEqual([e3.position, e4.position, e5.position], [1, 2, 3]);
  assert.ok(e3.id < e4.id && e4.id < e5.id);

  const left = await leave(c[4], deal.id);
  assert.equal(left.status, 200, JSON.stringify(left.body));
  assert.equal(left.body.entry.status, 'CANCELLED');
  assert.equal(left.body.entry.position, null);
  assert.equal(left.body.queue_length, 2);
  assert.equal((await view(c[5], deal.id)).body.entry.position, 2, 'customer 5 moved up');
  assert.equal((await view(c[3], deal.id)).body.entry.position, 1);
  assert.equal((await view(c[4], deal.id)).body.entry, null, 'customer 4 is no longer in the queue');

  const notWaiting = await leave(c[4], deal.id);
  assert.equal(notWaiting.status, 404);

  const rejoin = await join(c[4], deal.id);
  assert.equal(rejoin.status, 201);
  assert.equal(rejoin.body.entry.position, 3, 'a customer who rejoins goes to the end of the line');
  assert.ok(rejoin.body.entry.id > e5.id);

  const all = await rows(deal.id);
  assert.deepEqual(all.map((r) => r.status), ['WAITING', 'CANCELLED', 'WAITING', 'WAITING']);
  assert.ok(all[1].resolved_at, 'a cancelled entry records when it was resolved');
});

test('leave: the same key replays the answer; an active offer cannot be "left"', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  const key = FX.nextKey('l');
  const first = await leave(c[3], deal.id, key);
  assert.equal(first.status, 200);
  const replay = await leave(c[3], deal.id, key);
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replayed'), 'true');
  assert.equal(replay.body.entry.id, first.body.entry.id);

  // simulate Batch 14's offer: an OFFERED entry (the database allows it; the API refuses "leave")
  const joined = (await join(c[5], deal.id)).body.entry;
  const [{ id: userId }] = await select('SELECT id FROM users WHERE email = :e', { e: customerAccount(5).email });
  const [res] = await select(
    `INSERT INTO reservations (deal_id, user_id, quantity, status, expires_at)
     VALUES (:dealId, :userId, 1, 'OFFERED', now() + interval '5 minutes') RETURNING id`,
    { dealId: deal.id, userId },
  );
  await sequelize.query(
    "UPDATE waitlist_entries SET status = 'OFFERED', offer_reservation_id = :rid, offered_at = now() WHERE id = :id",
    { replacements: { rid: res.id, id: joined.id } },
  );
  const refused = await leave(c[5], deal.id);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error.code, 'INVALID_STATE');
});

// ------------------------------------------------------------------ views and authorization
test('view: a customer sees only their own entry (no names or emails); staff see the whole queue', async () => {
  const deal = await soldOutDeal();
  await join(c[3], deal.id);
  await join(c[4], deal.id);

  const mine = await view(c[4], deal.id);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.entry.position, 2);
  assert.equal(mine.body.queue_length, 2);
  assert.equal(mine.body.entries, undefined, 'a customer never receives the queue');
  assert.ok(!JSON.stringify(mine.body).includes('@dealdrop.test'), 'no email address in a customer response');

  assert.equal((await view(c[6], deal.id)).body.entry, null, 'a customer who has not joined sees no entry');

  for (const cookie of [c.admin, c.manager]) {
    const staff = await view(cookie, deal.id);
    assert.equal(staff.status, 200);
    assert.equal(staff.body.queue_length, 2);
    assert.deepEqual(staff.body.entries.map((e) => e.user.email), [customerAccount(3).email, customerAccount(4).email]);
    assert.deepEqual(staff.body.entries.map((e) => e.position), [1, 2]);
  }
});

test('view: a Deal Manager cannot see the queue of another manager\'s deal (403); drafts are hidden from customers (404)', async () => {
  const deal = await soldOutDeal();
  const other = await view(c.otherManager, deal.id);
  assert.equal(other.status, 403);
  assert.equal(other.body.error.code, 'FORBIDDEN');

  const draft = await FX.createDraftDeal(c.manager);
  assert.equal((await view(c[3], draft.id)).status, 404);
  assert.equal((await view(c.admin, draft.id)).status, 200);
  assert.equal((await view(undefined, deal.id)).status, 401);
  assert.equal((await view(c[3], 2000000000)).status, 404);
});

// ------------------------------------------------------------------ concurrency
test('concurrency: the same customer joining 6 times at once (different keys) gets exactly one entry', async () => {
  const deal = await soldOutDeal();
  const results = await Promise.all(Array.from({ length: 6 }, () => join(c[3], deal.id)));
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409, 409, 409], JSON.stringify(results.map((r) => r.body)));
  for (const r of results.filter((x) => x.status === 409)) assert.equal(r.body.error.code, 'ALREADY_WAITLISTED');
  assert.equal((await rows(deal.id)).length, 1);
});

test('concurrency: a double-click (same key, 6 parallel requests) creates one entry and every answer is the same entry', async () => {
  const deal = await soldOutDeal();
  const key = FX.nextKey('w');
  const results = await Promise.all(Array.from({ length: 6 }, () => join(c[3], deal.id, key)));
  assert.ok(results.every((r) => r.status === 201), JSON.stringify(results.map((r) => r.status)));
  assert.equal(new Set(results.map((r) => r.body.entry.id)).size, 1);
  assert.equal((await rows(deal.id)).length, 1);
});

test('concurrency: 10 different customers joining at once get 10 entries and the positions 1..10, each used once', async () => {
  const deal = await soldOutDeal();
  const joiners = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const results = await Promise.all(joiners.map((n) => join(c[n], deal.id)));
  assert.ok(results.every((r) => r.status === 201), JSON.stringify(results.map((r) => r.body)));

  // the position each customer was TOLD when joining is exact too: 1..10, none repeated
  assert.deepEqual(results.map((r) => r.body.entry.position).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(results.every((r) => r.body.queue_length >= r.body.entry.position));

  const all = await rows(deal.id);
  assert.equal(all.length, 10);
  assert.equal(new Set(all.map((r) => r.id)).size, 10);

  const positions = [];
  for (const n of joiners) positions.push((await view(c[n], deal.id)).body.entry.position); // eslint-disable-line no-await-in-loop
  assert.deepEqual(positions.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('join vs release: with NO waiter the released unit becomes public, so joining is refused (STOCK_AVAILABLE)', async () => {
  const deal = await soldOutDeal();
  const hold = (await select("SELECT id FROM reservations WHERE deal_id = :id AND status = 'ACTIVE_HOLD' ORDER BY id LIMIT 1", { id: deal.id }))[0];
  assert.equal((await api('POST', `/reservations/${hold.id}/cancel`, { cookie: c[1] })).status, 200);
  assert.equal((await FX.getDeal(deal.id)).status, 'LIVE');

  const late = await join(c[4], deal.id);
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, 'STOCK_AVAILABLE');
});

// Batch 14 changed this on purpose: a unit released while someone waits is OFFERED to that person
// (not made public), so the deal stays SOLD_OUT and a new customer may still join the queue.
test('join vs release: with a waiter the released unit is offered to them, the deal stays SOLD_OUT, and a later join is accepted', async () => {
  const deal = await soldOutDeal();
  assert.equal((await join(c[3], deal.id)).status, 201);

  const hold = (await select("SELECT id FROM reservations WHERE deal_id = :id AND status = 'ACTIVE_HOLD' ORDER BY id LIMIT 1", { id: deal.id }))[0];
  assert.equal((await api('POST', `/reservations/${hold.id}/cancel`, { cookie: c[1] })).status, 200);
  assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT');
  assert.equal((await rows(deal.id))[0].status, 'OFFERED');

  const late = await join(c[4], deal.id);
  assert.equal(late.status, 201, JSON.stringify(late.body));
  assert.equal(late.body.entry.position, 1, 'the offered customer has left the waiting line, so the newcomer is first');
});

// ------------------------------------------------------------------ the waitlist never touches stock
test('stock and ledger are untouched by joining and leaving; the deal still reconciles', async () => {
  const deal = await soldOutDeal();
  const before = await FX.getDeal(deal.id);
  const ledgerBefore = (await select('SELECT count(*)::int AS n FROM ledger_entries WHERE deal_id = :id', { id: deal.id }))[0].n;

  await join(c[3], deal.id);
  await join(c[4], deal.id);
  await leave(c[3], deal.id);

  const after = await FX.getDeal(deal.id);
  assert.deepEqual(
    [after.available_stock, after.held_stock, after.sold_stock, after.status],
    [before.available_stock, before.held_stock, before.sold_stock, before.status],
  );
  const ledgerAfter = (await select('SELECT count(*)::int AS n FROM ledger_entries WHERE deal_id = :id', { id: deal.id }))[0].n;
  assert.equal(ledgerAfter, ledgerBefore);
  await FX.assertBalanced(c.admin, deal.id);
});

// ------------------------------------------------------------------ database shape rules
test('database: waitlist rows must have a valid status and a consistent shape', async () => {
  const deal = await soldOutDeal();
  const [{ id: userId }] = await select('SELECT id FROM users WHERE email = :e', { e: customerAccount(6).email });
  const insert = (set, values) => sequelize.query(
    `INSERT INTO waitlist_entries (deal_id, user_id, ${set}) VALUES (:dealId, :userId, ${values})`,
    { replacements: { dealId: deal.id, userId } },
  );
  await assert.rejects(insert('status', "'BOGUS'"), /waitlist_(shape|status)_valid/); // PostgreSQL reports the first failing check
  await assert.rejects(insert('status', "'OFFERED'"), /waitlist_shape_valid/); // an offer must name its reservation
  await assert.rejects(insert('status, resolved_at', "'WAITING', now()"), /waitlist_shape_valid/);
  await assert.rejects(insert('status, resolved_at', "'CLOSED', now()"), /waitlist_close_reason_valid/); // CLOSED needs a reason
  await assert.rejects(insert('status, close_reason', "'WAITING', 'deal_ended'"), /waitlist_close_reason_valid/);
  await assert.rejects(insert('status, resolved_at, close_reason', "'CLOSED', now(), 'because'"), /waitlist_close_reason_valid/);
  // a correctly closed entry is accepted
  await insert('status, resolved_at, close_reason', "'CLOSED', now(), 'deal_ended'");
});

// ------------------------------------------------------------------ join and release coordinate on the DEAL ROW
// Both sides lock the same row: a join takes a SHARED lock on the deal, a release (which UPDATEs the
// deal) takes the exclusive one. So one always waits for the other and neither can miss the other.
// (Batch 14 adds the "offer the unit to the waiting customer" step INSIDE that same release
// transaction, after locking the deal row; these tests keep guarding the coordination it relies on.)
test('coordination: a release waits for a join that is still in progress', async () => {
  const deal = await soldOutDeal();
  const holdId = (await select("SELECT id FROM reservations WHERE deal_id = :id AND user_id = (SELECT id FROM users WHERE email = :e)", { id: deal.id, e: customerAccount(1).email }))[0].id;

  const joinInProgress = await sequelize.transaction(); // plays "a join that has locked the deal and not committed yet"
  try {
    await waitlistSql.lockDealShared(joinInProgress, deal.id);
    const release = api('POST', `/reservations/${holdId}/cancel`, { cookie: c[1] }); // a real release over HTTP
    assert.equal(await stillWaiting(release), true, 'the release must wait for the join to finish');
    assert.equal((await FX.getDeal(deal.id)).status, 'SOLD_OUT', 'nothing was released while the join was in progress');
    await joinInProgress.commit();
    const res = await release;
    assert.equal(res.status, 200, JSON.stringify(res.body));
  } finally {
    if (!joinInProgress.finished) await joinInProgress.rollback();
  }
  assert.equal((await FX.getDeal(deal.id)).status, 'LIVE');
  await FX.assertBalanced(c.admin, deal.id);
});

test('coordination: a join waits for a release in progress, then sees the NEW state (LIVE -> STOCK_AVAILABLE)', async () => {
  const deal = await soldOutDeal();
  const releaseInProgress = await sequelize.transaction(); // plays "a release that has locked the deal row"
  try {
    await sequelize.query('SELECT id FROM deals WHERE id = :id FOR UPDATE', { replacements: { id: deal.id }, transaction: releaseInProgress, type: QueryTypes.SELECT });
    const joining = join(c[3], deal.id);
    assert.equal(await stillWaiting(joining), true, 'the join must wait for the release to finish');
    // the release frees one unit publicly and commits
    await sequelize.query('UPDATE deals SET status = \'LIVE\', available_stock = 1, held_stock = 1 WHERE id = :id', { replacements: { id: deal.id }, transaction: releaseInProgress });
    await releaseInProgress.commit();
    const res = await joining;
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'STOCK_AVAILABLE');
  } finally {
    if (!releaseInProgress.finished) await releaseInProgress.rollback();
  }
  assert.equal((await rows(deal.id)).length, 0, 'no waitlist entry may be left behind on a deal that has public stock');
});

test('coordination: a join that waited for a release which kept the deal SOLD_OUT joins normally', async () => {
  const deal = await soldOutDeal();
  const releaseInProgress = await sequelize.transaction();
  try {
    await sequelize.query('SELECT id FROM deals WHERE id = :id FOR UPDATE', { replacements: { id: deal.id }, transaction: releaseInProgress, type: QueryTypes.SELECT });
    const joining = join(c[3], deal.id);
    assert.equal(await stillWaiting(joining), true);
    await releaseInProgress.commit(); // the deal is still SOLD_OUT (this is what a hand-over to another waiter looks like)
    const res = await joining;
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.entry.position, 1);
  } finally {
    if (!releaseInProgress.finished) await releaseInProgress.rollback();
  }
});

test('coordination: join and cancel racing 8 times never deadlock and always end in a consistent state', async () => {
  for (let round = 1; round <= 8; round += 1) {
    const deal = await soldOutDeal(); // eslint-disable-line no-await-in-loop
    const holdId = (await select("SELECT id FROM reservations WHERE deal_id = :id AND user_id = (SELECT id FROM users WHERE email = :e)", { id: deal.id, e: customerAccount(1).email }))[0].id; // eslint-disable-line no-await-in-loop
    const [joined, cancelled] = await Promise.all([ // eslint-disable-line no-await-in-loop
      join(c[3], deal.id),
      api('POST', `/reservations/${holdId}/cancel`, { cookie: c[1] }),
    ]);
    assert.equal(cancelled.status, 200, `round ${round}: ${JSON.stringify(cancelled.body)}`);
    if (joined.status === 201) {
      assert.equal((await rows(deal.id)).length, 1, `round ${round}: the joiner is in the queue`); // eslint-disable-line no-await-in-loop
    } else {
      assert.equal(joined.status, 409, `round ${round}: ${JSON.stringify(joined.body)}`);
      assert.equal(joined.body.error.code, 'STOCK_AVAILABLE', `round ${round}`);
      assert.equal((await rows(deal.id)).length, 0, `round ${round}: a refused join leaves no entry`); // eslint-disable-line no-await-in-loop
    }
    const left = (await FX.getDeal(deal.id)); // eslint-disable-line no-await-in-loop
    if (left.available_stock > 0) assert.equal((await rows(deal.id)).filter((r) => r.status === 'WAITING').length, 0, `round ${round}: public stock but someone still waits`); // eslint-disable-line no-await-in-loop
    await FX.assertBalanced(c.admin, deal.id); // eslint-disable-line no-await-in-loop
  }
});
