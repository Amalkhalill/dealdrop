'use strict';

// Phase 4 test: deal management over real HTTP, plus the worker's deal-transition job.
// Every deal created here is titled "TEST-DEAL ..." and every account uses @deals-test.local;
// all of them are deleted at the end.
//
// The real worker container is also running and sweeping once a second, so these tests only
// ever assert END states (e.g. "after the sweep the deal is LIVE"), which hold whether the
// container or this test ran the sweep first.

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { QueryTypes } = require('sequelize');
const { sequelize } = require('../src/db/sequelize');
const { runDealTransitions } = require('../src/worker/jobs/dealTransitions');
const { startServer, stopServer, api } = require('./helpers/http');

const ADMIN = { email: 'admin@dealdrop.test', password: 'Admin@12345' };
const MANAGER = { email: 'manager@dealdrop.test', password: 'Manager@12345' };
const CUSTOMER = { email: 'customer01@dealdrop.test', password: 'Customer@12345' };
const PASSWORD = 'Test-pass-123';

const RUN = Date.now().toString(36);
const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const startedAt = new Date(Date.now() - 2000);
let counter = 0;

const select = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT });
const getRow = async (id) => (await select('SELECT * FROM deals WHERE id = :id', { id }))[0];
const cookies = {};

async function loginAs({ email, password }) {
  const res = await api('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, `login failed for ${email}: ${JSON.stringify(res.body)}`);
  return res.cookie;
}

const dealBody = (overrides = {}) => ({
  title: `TEST-DEAL ${RUN}-${++counter}`,
  description: 'Test deal',
  original_price: 100,
  deal_price: 60,
  total_stock: 10,
  go_live_at: iso(DAY),
  ends_at: iso(2 * DAY),
  per_customer_limit: 2,
  hold_minutes: 10,
  ...overrides,
});

async function createDeal(cookie, overrides) {
  const res = await api('POST', '/deals', { cookie, body: dealBody(overrides) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.deal;
}

async function makeScheduled(cookie, overrides) {
  const deal = await createDeal(cookie, overrides);
  const res = await api('POST', `/deals/${deal.id}/schedule`, { cookie });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.deal;
}

// Schedules a deal, moves its go-live time into the past, and lets the sweep make it LIVE.
async function makeLive(cookie, overrides) {
  const deal = await makeScheduled(cookie, overrides);
  await sequelize.query(
    "UPDATE deals SET go_live_at = now() - interval '1 hour', ends_at = now() + interval '1 hour' WHERE id = :id",
    { replacements: { id: deal.id } },
  );
  await runDealTransitions();
  assert.equal((await getRow(deal.id)).status, 'LIVE');
  return deal;
}

before(async () => {
  await startServer();
  cookies.admin = await loginAs(ADMIN);
  cookies.manager = await loginAs(MANAGER);
  cookies.customer = await loginAs(CUSTOMER);

  const email = `deals-mgr2-${RUN}@deals-test.local`;
  const created = await api('POST', '/users', {
    cookie: cookies.admin,
    body: { name: 'Other Manager', email, password: PASSWORD, role: 'deal_manager' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  cookies.otherManager = await loginAs({ email, password: PASSWORD });
  cookies.managerId = (await api('GET', '/auth/me', { cookie: cookies.manager })).body.user.id;
});

after(async () => {
  await sequelize.query("DELETE FROM deals WHERE title LIKE 'TEST-DEAL %'");
  await sequelize.query("DELETE FROM users WHERE email LIKE '%@deals-test.local'");
  await sequelize.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE revoked_at IS NULL AND created_at >= :startedAt
        AND user_id IN (SELECT id FROM users WHERE email LIKE '%@dealdrop.test')`,
    { replacements: { startedAt } },
  );
  await stopServer();
});

// ------------------------------------------------------------------ create
test('create: a deal manager creates a DRAFT; stock fields start equal; money is exact', async () => {
  const deal = await createDeal(cookies.manager, { total_stock: 10 });
  assert.equal(deal.status, 'DRAFT');
  assert.equal(deal.created_by, cookies.managerId);
  assert.deepEqual(
    [deal.starting_stock, deal.total_stock, deal.available_stock, deal.held_stock, deal.sold_stock],
    [10, 10, 10, 0, 0],
  );
  assert.equal(deal.original_price, '100.00');
  assert.equal(deal.deal_price, '60.00');
  assert.equal(deal.per_customer_limit, 2);
  assert.equal(deal.hold_minutes, 10);
});

test('create: admin may create; customer -> 403; no login -> 401', async () => {
  assert.equal((await api('POST', '/deals', { cookie: cookies.admin, body: dealBody() })).status, 201);

  const asCustomer = await api('POST', '/deals', { cookie: cookies.customer, body: dealBody() });
  assert.equal(asCustomer.status, 403);
  assert.equal(asCustomer.body.error.code, 'FORBIDDEN');

  assert.equal((await api('POST', '/deals', { body: dealBody() })).status, 401);
});

test('create: validation (cross-field rules, ranges, formats, unknown fields)', async () => {
  const bad = [
    ['deal price above original', { deal_price: 150 }],
    ['end before start', { go_live_at: iso(2 * DAY), ends_at: iso(DAY) }],
    ['limit above stock', { total_stock: 5, per_customer_limit: 6 }],
    ['zero stock', { total_stock: 0 }],
    ['fractional stock', { total_stock: 2.5 }],
    ['blank title', { title: '   ' }],
    ['price with 3 decimals', { deal_price: 10.999 }],
    ['negative price', { original_price: -5 }],
    ['not a date', { go_live_at: 'tomorrow' }],
    ['image url without http', { image_url: 'ftp://example.com/a.png' }],
    ['hold of 0 minutes', { hold_minutes: 0 }],
    ['unknown field: status', { status: 'LIVE' }],
    ['unknown field: available_stock', { available_stock: 999 }],
    ['unknown field: created_by', { created_by: 1 }],
  ];
  for (const [label, overrides] of bad) {
    const res = await api('POST', '/deals', { cookie: cookies.manager, body: dealBody(overrides) });
    assert.equal(res.status, 400, `${label}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR', label);
  }
  const missing = dealBody();
  delete missing.deal_price;
  assert.equal((await api('POST', '/deals', { cookie: cookies.manager, body: missing })).status, 400);
});

// ------------------------------------------------------------------ visibility
test('visibility: a DRAFT is hidden (404) from customers and other managers, visible to its owner and admins', async () => {
  const tag = `${RUN}-vis`;
  const draft = await createDeal(cookies.manager, { title: `TEST-DEAL ${tag}` });

  assert.equal((await api('GET', `/deals/${draft.id}`, { cookie: cookies.customer })).status, 404);
  assert.equal((await api('GET', `/deals/${draft.id}`, { cookie: cookies.otherManager })).status, 404);
  assert.equal((await api('GET', `/deals/${draft.id}`, { cookie: cookies.manager })).status, 200);
  assert.equal((await api('GET', `/deals/${draft.id}`, { cookie: cookies.admin })).status, 200);

  const idsFor = async (cookie) => {
    const res = await api('GET', `/deals?q=${encodeURIComponent(tag)}`, { cookie });
    assert.equal(res.status, 200);
    return res.body.data.map((d) => d.id);
  };
  assert.deepEqual(await idsFor(cookies.customer), []);
  assert.deepEqual(await idsFor(cookies.otherManager), []);
  assert.deepEqual(await idsFor(cookies.manager), [draft.id]);
  assert.deepEqual(await idsFor(cookies.admin), [draft.id]);

  // once scheduled it is public
  await api('POST', `/deals/${draft.id}/schedule`, { cookie: cookies.manager });
  assert.equal((await api('GET', `/deals/${draft.id}`, { cookie: cookies.customer })).status, 200);
  assert.deepEqual(await idsFor(cookies.customer), [draft.id]);
  assert.deepEqual(await idsFor(cookies.otherManager), [draft.id]);

  // and a draft again after unscheduling
  await api('POST', `/deals/${draft.id}/unschedule`, { cookie: cookies.manager });
  assert.equal((await api('GET', `/deals/${draft.id}`, { cookie: cookies.customer })).status, 404);
});

test('get: customers get a trimmed view; staff get everything; server_time is included; bad ids are handled', async () => {
  const deal = await makeScheduled(cookies.manager);

  const asCustomer = await api('GET', `/deals/${deal.id}`, { cookie: cookies.customer });
  assert.equal(asCustomer.status, 200);
  assert.equal(asCustomer.body.deal.available_stock, 10);
  for (const hidden of ['created_by', 'starting_stock', 'held_stock', 'sold_stock']) {
    assert.equal(asCustomer.body.deal[hidden], undefined, `${hidden} must be hidden from customers`);
  }
  assert.ok(!Number.isNaN(Date.parse(asCustomer.body.server_time)));

  const asStaff = await api('GET', `/deals/${deal.id}`, { cookie: cookies.manager });
  assert.equal(asStaff.body.deal.held_stock, 0);
  assert.equal(asStaff.body.deal.created_by, cookies.managerId);

  assert.equal((await api('GET', '/deals/abc', { cookie: cookies.customer })).status, 400);
  assert.equal((await api('GET', '/deals/99999999999', { cookie: cookies.customer })).status, 400);
  assert.equal((await api('GET', '/deals/2000000000', { cookie: cookies.customer })).status, 404);
  assert.equal((await api('GET', `/deals/${deal.id}`)).status, 401);
});

test('list: pagination, filters, sorting and validation', async () => {
  await makeScheduled(cookies.manager);
  await makeScheduled(cookies.manager);

  const page = await api('GET', '/deals?page=1&page_size=2', { cookie: cookies.customer });
  assert.equal(page.status, 200);
  assert.equal(page.body.data.length, 2);
  assert.ok(page.body.total >= 3);
  assert.equal(page.body.page, 1);
  assert.equal(page.body.page_size, 2);
  assert.ok(!Number.isNaN(Date.parse(page.body.server_time)));

  const live = await api('GET', '/deals?status=LIVE&page_size=100', { cookie: cookies.customer });
  assert.ok(live.body.data.every((d) => d.status === 'LIVE'));

  const asc = await api('GET', `/deals?q=${encodeURIComponent(`TEST-DEAL ${RUN}`)}&sort=go_live_asc&page_size=100`, { cookie: cookies.admin });
  const times = asc.body.data.map((d) => Date.parse(d.go_live_at));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));

  const mine = await api('GET', `/deals?mine=true&q=${encodeURIComponent(`TEST-DEAL ${RUN}`)}&page_size=100`, { cookie: cookies.otherManager });
  assert.equal(mine.body.data.length, 0, 'the other manager created no deals');

  assert.equal((await api('GET', '/deals?page_size=1000', { cookie: cookies.customer })).status, 400);
  assert.equal((await api('GET', '/deals?status=BOGUS', { cookie: cookies.customer })).status, 400);
  assert.equal((await api('GET', '/deals?sort=random', { cookie: cookies.customer })).status, 400);
});

// ------------------------------------------------------------------ edit
test('edit: DRAFT and SCHEDULED deals are editable; stock fields move together', async () => {
  const deal = await createDeal(cookies.manager);

  const res = await api('PATCH', `/deals/${deal.id}`, {
    cookie: cookies.manager,
    body: { title: `TEST-DEAL ${RUN}-edited`, total_stock: 25, deal_price: 55.5, per_customer_limit: 3 },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const row = await getRow(deal.id);
  assert.equal(row.title, `TEST-DEAL ${RUN}-edited`);
  assert.deepEqual([row.starting_stock, row.total_stock, row.available_stock, row.held_stock, row.sold_stock], [25, 25, 25, 0, 0]);
  assert.equal(row.deal_price, '55.50');
  assert.equal(row.per_customer_limit, 3);

  await api('POST', `/deals/${deal.id}/schedule`, { cookie: cookies.manager });
  const again = await api('PATCH', `/deals/${deal.id}`, { cookie: cookies.manager, body: { total_stock: 40 } });
  assert.equal(again.status, 200, 'a SCHEDULED deal is still editable');
  assert.equal((await getRow(deal.id)).available_stock, 40);
});

test('edit: invalid edits are refused (merged rules, unknown fields, empty body, status smuggling)', async () => {
  const deal = await createDeal(cookies.manager, { total_stock: 10, per_customer_limit: 2, deal_price: 60 });
  const patch = (body) => api('PATCH', `/deals/${deal.id}`, { cookie: cookies.manager, body });

  assert.equal((await patch({ total_stock: 1 })).status, 400, 'limit (2) would exceed the new stock (1)');
  assert.equal((await patch({ deal_price: 500 })).status, 400, 'deal price above the saved original price');
  assert.equal((await patch({ ends_at: iso(-DAY) })).status, 400, 'end before the saved go-live time');
  assert.equal((await patch({})).status, 400);
  assert.equal((await patch({ status: 'LIVE' })).status, 400);
  assert.equal((await patch({ available_stock: 99 })).status, 400);

  const row = await getRow(deal.id);
  assert.equal(row.status, 'DRAFT');
  assert.equal(row.total_stock, 10);
});

test('edit: ownership and roles (admin any, manager own only, customer never; 404 vs 403 by visibility)', async () => {
  const deal = await createDeal(cookies.manager);
  const edit = (cookie) => api('PATCH', `/deals/${deal.id}`, { cookie, body: { description: 'changed' } });

  assert.equal((await edit(cookies.otherManager)).status, 404, 'another manager cannot even see a draft');
  assert.equal((await edit(cookies.customer)).status, 403);
  assert.equal((await edit(cookies.admin)).status, 200, 'admin can edit any deal');

  await api('POST', `/deals/${deal.id}/schedule`, { cookie: cookies.manager });
  const other = await edit(cookies.otherManager);
  assert.equal(other.status, 403, 'a scheduled deal is visible, so the answer is 403');
  assert.equal(other.body.error.code, 'FORBIDDEN');
  assert.equal((await edit(cookies.manager)).status, 200);
  assert.equal((await api('PATCH', '/deals/2000000000', { cookie: cookies.admin, body: { description: 'x' } })).status, 404);
});

test('edit: once a deal is LIVE nobody can edit it, not the owner and not an admin', async () => {
  const deal = await makeLive(cookies.manager);
  const before = await getRow(deal.id);

  for (const cookie of [cookies.manager, cookies.admin]) {
    for (const body of [{ title: 'new title' }, { total_stock: 99 }, { deal_price: 1 }, { ends_at: iso(5 * DAY) }]) {
      const res = await api('PATCH', `/deals/${deal.id}`, { cookie, body });
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.equal(res.body.error.code, 'INVALID_STATE');
    }
  }
  const after = await getRow(deal.id);
  assert.equal(after.title, before.title);
  assert.deepEqual(
    [after.starting_stock, after.total_stock, after.available_stock],
    [before.starting_stock, before.total_stock, before.available_stock],
  );
});

// ------------------------------------------------------------------ schedule / unschedule / end
test('schedule and unschedule: legal moves work, illegal moves are 409', async () => {
  const deal = await createDeal(cookies.manager);
  const call = (action, cookie = cookies.manager) => api('POST', `/deals/${deal.id}/${action}`, { cookie });

  assert.equal((await call('unschedule')).status, 409, 'a DRAFT cannot be unscheduled');
  assert.equal((await call('end')).status, 409, 'a DRAFT cannot be ended');

  const scheduled = await call('schedule');
  assert.equal(scheduled.status, 200);
  assert.equal(scheduled.body.deal.status, 'SCHEDULED');
  assert.equal((await call('schedule')).status, 409, 'already scheduled');
  assert.equal((await call('end')).status, 409, 'a SCHEDULED deal cannot be ended');

  const back = await call('unschedule');
  assert.equal(back.status, 200);
  assert.equal(back.body.deal.status, 'DRAFT');
});

test('schedule: refused when the end time has already passed', async () => {
  const deal = await createDeal(cookies.manager, { go_live_at: iso(-2 * 60 * 60 * 1000), ends_at: iso(-60 * 60 * 1000) });
  const res = await api('POST', `/deals/${deal.id}/schedule`, { cookie: cookies.manager });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_SCHEDULE');
  assert.equal((await getRow(deal.id)).status, 'DRAFT');
});

test('transitions: wrong role and wrong owner', async () => {
  const deal = await createDeal(cookies.manager);
  const call = (action, cookie) => api('POST', `/deals/${deal.id}/${action}`, { cookie });

  assert.equal((await call('schedule', cookies.customer)).status, 403);
  assert.equal((await call('schedule', cookies.otherManager)).status, 404, 'cannot see the draft');
  assert.equal((await call('schedule', cookies.admin)).status, 200, 'admin may schedule any deal');
  assert.equal((await call('unschedule', cookies.otherManager)).status, 403, 'visible now, but not theirs');
  assert.equal((await call('unschedule', cookies.customer)).status, 403);
  assert.equal((await call('schedule', undefined)).status, 401);
});

test('concurrency: 5 simultaneous "schedule" requests -> exactly one wins', async () => {
  const deal = await createDeal(cookies.manager);
  const results = await Promise.all(
    Array.from({ length: 5 }, () => api('POST', `/deals/${deal.id}/schedule`, { cookie: cookies.manager })),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
  assert.equal((await getRow(deal.id)).status, 'SCHEDULED');
});

test('end: staff can end a LIVE or SOLD_OUT deal early; ENDED is final', async () => {
  const live = await makeLive(cookies.manager);
  assert.equal((await api('POST', `/deals/${live.id}/end`, { cookie: cookies.customer })).status, 403);
  assert.equal((await api('POST', `/deals/${live.id}/end`, { cookie: cookies.otherManager })).status, 403);
  const ended = await api('POST', `/deals/${live.id}/end`, { cookie: cookies.manager });
  assert.equal(ended.status, 200);
  assert.equal(ended.body.deal.status, 'ENDED');
  assert.equal((await api('POST', `/deals/${live.id}/end`, { cookie: cookies.manager })).status, 409);
  assert.equal((await api('POST', `/deals/${live.id}/schedule`, { cookie: cookies.manager })).status, 409);
  assert.equal((await api('PATCH', `/deals/${live.id}`, { cookie: cookies.admin, body: { title: 'x' } })).status, 409);

  // a SOLD_OUT deal (forced through SQL here; real sell-outs arrive in Batch 5) can be ended too
  const soldOut = await makeLive(cookies.manager);
  await sequelize.query(
    "UPDATE deals SET status = 'SOLD_OUT', available_stock = 0, sold_stock = total_stock WHERE id = :id",
    { replacements: { id: soldOut.id } },
  );
  const endedSoldOut = await api('POST', `/deals/${soldOut.id}/end`, { cookie: cookies.admin });
  assert.equal(endedSoldOut.status, 200);
  assert.equal(endedSoldOut.body.deal.status, 'ENDED');
});

// ------------------------------------------------------------------ worker job
test('worker: a SCHEDULED deal whose go-live time has come becomes LIVE; stock is untouched', async () => {
  const deal = await makeScheduled(cookies.manager, { total_stock: 7 });
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: deal.id } });
  await runDealTransitions();
  const row = await getRow(deal.id);
  assert.equal(row.status, 'LIVE');
  assert.deepEqual([row.total_stock, row.available_stock, row.held_stock, row.sold_stock], [7, 7, 0, 0]);

  const seen = await api('GET', `/deals/${deal.id}`, { cookie: cookies.customer });
  assert.equal(seen.body.deal.status, 'LIVE');
});

test('worker: a deal that is not due yet is left alone; DRAFT deals never go live', async () => {
  const scheduled = await makeScheduled(cookies.manager);
  const draft = await createDeal(cookies.manager, { go_live_at: iso(-60 * 60 * 1000), ends_at: iso(DAY) });
  await runDealTransitions();
  assert.equal((await getRow(scheduled.id)).status, 'SCHEDULED');
  assert.equal((await getRow(draft.id)).status, 'DRAFT', 'only SCHEDULED deals can go live');
});

test('worker: LIVE and SOLD_OUT deals past their end time become ENDED; a future end time is left alone', async () => {
  const live = await makeLive(cookies.manager);
  const soldOut = await makeLive(cookies.manager);
  const stillRunning = await makeLive(cookies.manager);
  await sequelize.query(
    "UPDATE deals SET status = 'SOLD_OUT', available_stock = 0, sold_stock = total_stock WHERE id = :id",
    { replacements: { id: soldOut.id } },
  );
  await sequelize.query(
    "UPDATE deals SET go_live_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' WHERE id IN (:a, :b)",
    { replacements: { a: live.id, b: soldOut.id } },
  );
  await runDealTransitions();
  assert.equal((await getRow(live.id)).status, 'ENDED');
  assert.equal((await getRow(soldOut.id)).status, 'ENDED');
  assert.equal((await getRow(stillRunning.id)).status, 'LIVE');
});

test('worker: a SCHEDULED deal whose whole window is already over passes through LIVE and ends in the same run', async () => {
  const deal = await makeScheduled(cookies.manager);
  await sequelize.query(
    "UPDATE deals SET go_live_at = now() - interval '2 hours', ends_at = now() - interval '1 hour' WHERE id = :id",
    { replacements: { id: deal.id } },
  );
  await runDealTransitions();
  assert.equal((await getRow(deal.id)).status, 'ENDED');
});

test('worker: running the sweep twice, or at the same moment, is safe', async () => {
  const deal = await makeScheduled(cookies.manager);
  await sequelize.query("UPDATE deals SET go_live_at = now() - interval '1 minute' WHERE id = :id", { replacements: { id: deal.id } });
  await Promise.all([runDealTransitions(), runDealTransitions(), runDealTransitions()]);
  await runDealTransitions();
  assert.equal((await getRow(deal.id)).status, 'LIVE');
});

// ------------------------------------------------------------------ docs
test('docs: the deal endpoints are in the OpenAPI spec', async () => {
  const spec = await api('GET', '/openapi.json');
  for (const path of ['/deals', '/deals/{id}', '/deals/{id}/schedule', '/deals/{id}/unschedule', '/deals/{id}/end']) {
    assert.ok(spec.body.paths[path], `${path} is missing from the OpenAPI spec`);
  }
  assert.ok(spec.body.components.schemas.Deal);
});