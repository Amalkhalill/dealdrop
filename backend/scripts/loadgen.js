'use strict';

// DealDrop load test (file name is NOT *-test.js on purpose: `node --test` would treat that as a test
// file and run this 90-second script inside `npm test`).
// N customers rush a limited-stock deal at go-live.
//
//   docker compose exec api node scripts/loadgen.js
//
// What it does, in order:
//   1. Creates LOAD_USERS customer accounts + sessions straight in the database (fast set-up only;
//      the test itself uses the real HTTP API).
//   2. As Admin, creates a deal (LOAD_STOCK units, limit LOAD_LIMIT per customer), schedules it
//      and waits for the WORKER to turn it LIVE at go-live time.
//   3. Fires every customer at once: reserve, with double-clicks, retries after success and
//      customers who try to grab more than their limit.
//   4. Customers pay (LOAD_PAY_RATE of them). Outcomes are random (mock random mode) or come
//      from the test cards. The rest let their hold expire.
//   5. Waits until every hold is resolved (paid, declined+expired, or expired).
//   6. Checks the result against the DATABASE (not against what the API said) and prints a summary.
//
// Exit code 0 = every guarantee held. Exit code 1 = something broke (the summary says what).

const { performance } = require('node:perf_hooks');

// ---------------------------------------------------------------- configuration

function readConfig(env = process.env) {
  const get = (k, d) => (env[k] === undefined || env[k] === '' ? d : env[k]);
  const num = (k, d) => {
    const n = Number(get(k, d));
    if (!Number.isFinite(n)) throw new Error(`${k} must be a number`);
    return n;
  };
  return {
    baseUrl: get('LOAD_BASE_URL', `http://127.0.0.1:${get('API_PORT', '4000')}`),
    users: num('LOAD_USERS', 1000),
    stock: num('LOAD_STOCK', 50),
    limit: num('LOAD_LIMIT', 2),
    holdMinutes: num('LOAD_HOLD_MINUTES', 1),
    goLiveSeconds: num('LOAD_GO_LIVE_SECONDS', 12),
    payRate: num('LOAD_PAY_RATE', 0.7),
    payments: get('LOAD_PAYMENTS', 'auto'), // auto | random | cards
    seed: num('LOAD_SEED', 42),
    settleExtraSeconds: num('LOAD_SETTLE_EXTRA_SECONDS', 120),
    endDeal: get('LOAD_END_DEAL', 'true') !== 'false',
    sessionCookieName: get('SESSION_COOKIE_NAME', 'dealdrop_session'),
    adminEmail: get('LOAD_ADMIN_EMAIL', 'admin@dealdrop.test'),
    adminPassword: get('LOAD_ADMIN_PASSWORD', 'Admin@12345'),
    bcryptCost: num('BCRYPT_COST', 10),
  };
}

const CARDS = { approved: '4242424242424242', declined: '4000000000000002', silent: '4000000000000119' };

// ---------------------------------------------------------------- SQL (exported so it can be tested)
const SQL = {
  seedUsers: `INSERT INTO users (name, email, password_hash, role)
              SELECT 'Load Customer ' || lpad(g::text, 4, '0'),
                     'load-' || lpad(g::text, 4, '0') || '@loadtest.dealdrop.test',
                     $2, 'customer'
                FROM generate_series(1, $1::int) AS g
              ON CONFLICT (email) DO NOTHING`,
  createSessions: `WITH picked AS (
                     SELECT id FROM users
                      WHERE email LIKE 'load-%@loadtest.dealdrop.test' AND is_active = TRUE
                      ORDER BY email LIMIT $1::int)
                   INSERT INTO sessions (user_id, expires_at)
                   SELECT id, now() + interval '3 hours' FROM picked
                   RETURNING id, user_id`,
  deal: `SELECT id, title, status, total_stock, starting_stock, available_stock, held_stock, sold_stock,
                per_customer_limit, go_live_at
           FROM deals WHERE id = $1`,
  openReservations: `SELECT COUNT(*)::int AS n FROM reservations
                      WHERE deal_id = $1 AND status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'OFFERED')`,
  reservationsByStatus: `SELECT status, COUNT(*)::int AS reservations, COALESCE(SUM(quantity), 0)::int AS units
                           FROM reservations WHERE deal_id = $1 GROUP BY status ORDER BY status`,
  limitBreaches: `SELECT user_id, SUM(quantity)::int AS units FROM reservations
                   WHERE deal_id = $1 AND status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'OFFERED')
                   GROUP BY user_id HAVING SUM(quantity) > $2::int`,
  lowestAvailable: `SELECT COALESCE(MIN(running), $2::int)::int AS lowest
                      FROM (SELECT $2::int + SUM(delta_available) OVER (ORDER BY id) AS running
                              FROM ledger_entries WHERE deal_id = $1) t`,
  doubleCharges: `SELECT p.reservation_id, COUNT(*)::int AS approved
                    FROM payments p JOIN reservations r ON r.id = p.reservation_id
                   WHERE r.deal_id = $1 AND p.status = 'APPROVED'
                   GROUP BY p.reservation_id HAVING COUNT(*) > 1`,
  paymentsByStatus: `SELECT p.status, COUNT(*)::int AS n
                       FROM payments p JOIN reservations r ON r.id = p.reservation_id
                      WHERE r.deal_id = $1 GROUP BY p.status ORDER BY p.status`,
  paymentMismatches: `SELECT
      (SELECT COUNT(*)::int FROM reservations r
        WHERE r.deal_id = $1 AND r.status = 'CONFIRMED'
          AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.reservation_id = r.id AND p.status = 'APPROVED')) AS confirmed_without_payment,
      (SELECT COUNT(*)::int FROM payments p JOIN reservations r ON r.id = p.reservation_id
        WHERE r.deal_id = $1 AND p.status = 'APPROVED' AND r.status <> 'CONFIRMED') AS approved_not_confirmed`,
};

// ---------------------------------------------------------------- small helpers
function mulberry32(seed) { // tiny deterministic random generator: same seed, same customers
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (() => { const run = Date.now().toString(36); let n = 0; return (tag) => `load-${run}-${tag}-${++n}`; })();

class Counter {
  constructor() { this.map = new Map(); }
  add(name, by = 1) { this.map.set(name, (this.map.get(name) || 0) + by); }
  get(name) { return this.map.get(name) || 0; }
  entries() { return [...this.map.entries()].sort((a, b) => b[1] - a[1]); }
  total() { return [...this.map.values()].reduce((a, b) => a + b, 0); }
}

// ---------------------------------------------------------------- HTTP
function createHttp(baseUrl, fetchImpl = fetch) {
  // Returns { status, body, replayed }. status 0 = the network failed.
  async function call(method, path, { cookie, body, idemKey } = {}) {
    try {
      const res = await fetchImpl(baseUrl + path, {
        method,
        headers: {
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
          ...(idemKey ? { 'Idempotency-Key': idemKey } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
      return { status: res.status, body: json, replayed: res.headers.get('idempotent-replayed') === 'true', headers: res.headers };
    } catch (err) {
      return { status: 0, body: null, replayed: false, error: err.message };
    }
  }
  return { call };
}

const errorCode = (res) => (res.status === 0 ? 'NETWORK_ERROR' : (res.body && res.body.error && res.body.error.code) || `HTTP_${res.status}`);

// ---------------------------------------------------------------- the test
async function runLoadTest({ cfg, store, http, log = console.log }) {
  const started = performance.now();
  const stats = {
    reserve: new Counter(), // outcomes of every reserve request
    rejections: new Counter(), // reasons (error codes)
    pay: new Counter(),
    notes: new Counter(), // doubleSubmitPairs, replaysChecked, networkRetries ...
    violations: [], // strings describing broken guarantees seen by the client
  };
  const violation = (msg) => { if (stats.violations.length < 20) stats.violations.push(msg); stats.notes.add('violations'); };

  // ---- 1. customers
  log(`[1/6] Creating ${cfg.users} customer accounts and sessions...`);
  const sessions = await store.createCustomers(cfg.users, cfg.bcryptCost);
  const rngRoot = mulberry32(cfg.seed);
  const customers = sessions.slice(0, cfg.users).map((s, i) => {
    const rnd = mulberry32(Math.floor(rngRoot() * 2 ** 31) + i);
    return {
      index: i, userId: s.user_id, cookie: `${cfg.sessionCookieName}=${s.id}`, rnd,
      createdQty: 0, reservations: [],
      doubleClick: rnd() < 0.10, retryAfterSuccess: rnd() < 0.05, greedy: rnd() < 0.05, earlyBird: rnd() < 0.05,
      qty: rnd() < 0.5 ? 1 : 2,
    };
  });

  // ---- 2. deal
  log('[2/6] Creating and scheduling the deal as Admin...');
  const login = await http.call('POST', '/auth/login', { body: { email: cfg.adminEmail, password: cfg.adminPassword } });
  const setCookie = login.headers && login.headers.getSetCookie ? login.headers.getSetCookie() : [];
  const adminSession = setCookie.map((c) => c.split(';')[0]).find((c) => c.startsWith(`${cfg.sessionCookieName}=`));
  if (login.status !== 200 || !adminSession) throw new Error(`Admin login failed (${login.status}): ${JSON.stringify(login.body)}`);

  const goLiveAt = new Date(Date.now() + cfg.goLiveSeconds * 1000);
  const created = await http.call('POST', '/deals', {
    cookie: adminSession,
    body: {
      title: `Load Test ${new Date().toISOString()}`, description: `${cfg.users} customers vs ${cfg.stock} units`,
      original_price: 100, deal_price: 40, total_stock: cfg.stock, per_customer_limit: cfg.limit, hold_minutes: cfg.holdMinutes,
      go_live_at: goLiveAt.toISOString(), ends_at: new Date(goLiveAt.getTime() + 3 * 3600e3).toISOString(),
    },
  });
  if (created.status !== 201) throw new Error(`Could not create the deal (${created.status}): ${JSON.stringify(created.body)}`);
  const dealId = created.body.deal.id;
  const scheduled = await http.call('POST', `/deals/${dealId}/schedule`, { cookie: adminSession });
  if (scheduled.status !== 200) throw new Error(`Could not schedule the deal (${scheduled.status}): ${JSON.stringify(scheduled.body)}`);
  log(`      Deal #${dealId}: ${cfg.stock} units, limit ${cfg.limit} each, goes live in ${cfg.goLiveSeconds}s.`);

  // Early birds knock before go-live: the API must refuse them (DEAL_NOT_LIVE).
  const waitUntil = goLiveAt.getTime() - 800;
  await sleep(Math.max(0, waitUntil - Date.now()));
  await Promise.all(customers.filter((c) => c.earlyBird).map(async (c) => {
    const res = await http.call('POST', `/deals/${dealId}/reservations`, { cookie: c.cookie, body: { quantity: 1 }, idemKey: key('early') });
    stats.reserve.add('early_attempt');
    if (res.status === 201) violation(`customer ${c.userId} reserved BEFORE go-live`);
    else stats.rejections.add(errorCode(res));
  }));

  log('      Waiting for the worker to make the deal LIVE...');
  const liveDeadline = Date.now() + 60_000;
  for (;;) {
    const d = await store.getDeal(dealId);
    if (d.status === 'LIVE') break;
    if (Date.now() > liveDeadline) throw new Error(`Deal did not become LIVE within 60s (status ${d.status}). Is the worker running?`);
    await sleep(100);
  }

  // ---- 3. the rush
  log(`[3/6] GO! ${customers.length} customers reserve at the same moment...`);
  const burstStart = performance.now();

  // One reserve request. A network error is retried with the SAME key, so it can never create a second reservation.
  async function reserveRequest(c, quantity, idemKey) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      stats.reserve.add('requests');
      const res = await http.call('POST', `/deals/${dealId}/reservations`, { cookie: c.cookie, body: { quantity }, idemKey });
      if (res.status === 0) { stats.notes.add('networkRetries'); await sleep(100 * (attempt + 1)); continue; }
      if (errorCode(res) === 'IDEMPOTENCY_IN_PROGRESS') { stats.notes.add('inProgressRetries'); await sleep(150); continue; }
      return res;
    }
    return { status: 0, body: null, error: 'gave up after retries' };
  }

  function record(c, quantity, res) {
    if (res.status === 201) {
      stats.reserve.add('created');
      if (!c.reservations.some((r) => r.id === res.body.reservation.id)) {
        c.reservations.push({ id: res.body.reservation.id, quantity });
        c.createdQty += quantity;
      }
    } else {
      stats.reserve.add('rejected');
      stats.rejections.add(errorCode(res));
    }
  }

  await Promise.all(customers.map(async (c) => {
    const k1 = key('res');
    let first;
    if (c.doubleClick) {
      stats.notes.add('doubleSubmitPairs');
      const [a, b] = await Promise.all([reserveRequest(c, c.qty, k1), reserveRequest(c, c.qty, k1)]);
      if (a.status === 201 && b.status === 201 && a.body.reservation.id !== b.body.reservation.id) {
        violation(`double-click by customer ${c.userId} created TWO reservations (${a.body.reservation.id}, ${b.body.reservation.id})`);
      }
      if ((a.status === 201) !== (b.status === 201) && [a, b].some((r) => r.status === 201)) {
        const bad = [a, b].find((r) => r.status !== 201);
        if (errorCode(bad) !== 'NETWORK_ERROR') violation(`double-click by customer ${c.userId}: one request created, the other answered ${errorCode(bad)}`);
      }
      if (a.replayed || b.replayed) stats.notes.add('replayedResponses');
      first = a.status === 201 ? a : (b.status === 201 ? b : a); // the two answers describe ONE customer intent
      record(c, c.qty, first);
    } else {
      first = await reserveRequest(c, c.qty, k1);
      record(c, c.qty, first);
    }

    if (first.status === 201 && c.retryAfterSuccess) {
      stats.notes.add('replaysChecked');
      const again = await reserveRequest(c, c.qty, k1);
      if (again.status !== 201 || again.body.reservation.id !== first.body.reservation.id) {
        violation(`retry of a successful request by customer ${c.userId} did not return the original reservation`);
      } else if (again.replayed) stats.notes.add('replayedResponses');
    }

    if (first.status === 201 && c.greedy) { // tries to go over the limit with a NEW request
      stats.notes.add('greedyAttempts');
      const wouldBe = c.createdQty + 2;
      const res = await reserveRequest(c, 2, key('greedy'));
      if (res.status === 201 && wouldBe > cfg.limit) violation(`customer ${c.userId} got ${wouldBe} units, limit is ${cfg.limit}`);
      record(c, 2, res);
    }
  }));
  const burstSeconds = (performance.now() - burstStart) / 1000;
  log(`      Rush finished in ${burstSeconds.toFixed(1)}s: ${stats.reserve.get('created')} reservations created, ${stats.reserve.get('rejected')} rejected.`);

  // ---- 4. payments
  log('[4/6] Customers pay (some decline, some time out, some never pay)...');
  const payers = [];
  for (const c of customers) for (const r of c.reservations) if (c.rnd() < cfg.payRate) payers.push({ c, r });
  stats.notes.add('reservationsNotPaying', customers.reduce((n, c) => n + c.reservations.length, 0) - payers.length);

  let payMode = cfg.payments === 'cards' ? 'cards' : cfg.payments === 'random' ? 'random' : null;

  async function payRequest(c, r, body, idemKey) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const res = await http.call('POST', `/reservations/${r.id}/pay`, { cookie: c.cookie, body, idemKey });
      if (res.status === 0) { stats.notes.add('networkRetries'); await sleep(100 * (attempt + 1)); continue; }
      return res;
    }
    return { status: 0, body: null };
  }
  function payBody(c) {
    if (payMode === 'random') return { payment_mode: 'random' };
    const x = c.rnd();
    return { card_number: x < 0.7 ? CARDS.approved : x < 0.9 ? CARDS.declined : CARDS.silent };
  }
  const classify = (res) => {
    if (res.status === 200) return 'approved';
    if (res.status === 202) return 'pending (still confirming)';
    const code = errorCode(res);
    if (code === 'PAYMENT_DECLINED') return 'declined';
    if (code === 'HOLD_EXPIRED') return 'hold_expired';
    return `other:${code}`;
  };

  async function payOne(p) {
    const { c, r } = p;
    const k = key('pay');
    const body = payBody(c);
    let res;
    if (c.rnd() < 0.10) { // double-click on Pay
      stats.notes.add('payDoublePairs');
      const [a, b] = await Promise.all([payRequest(c, r, body, k), payRequest(c, r, body, k)]);
      res = a;
      stats.pay.add(`${classify(b)} (duplicate request)`);
    } else {
      res = await payRequest(c, r, body, k);
    }
    stats.pay.add(classify(res));
    if (classify(res) === 'declined' && c.rnd() < 0.5) { // customer retries after a decline
      stats.notes.add('payRetriesAfterDecline');
      const retryBody = payMode === 'random' ? { payment_mode: 'random' } : { card_number: CARDS.approved };
      stats.pay.add(`retry after decline -> ${classify(await payRequest(c, r, retryBody, key('pay-retry')))}`);
    }
  }

  if (payers.length > 0) {
    if (payMode === null) { // auto: try random mode once; fall back to test cards if the server says it is disabled
      const probe = payers.shift();
      const res = await payRequest(probe.c, probe.r, { payment_mode: 'random' }, key('probe'));
      if (errorCode(res) === 'RANDOM_PAYMENTS_DISABLED') {
        payMode = 'cards';
        log('      Random payment mode is OFF on this server, so the test cards are used instead (see README to enable random mode).');
        await payOne(probe);
      } else {
        payMode = 'random';
        stats.pay.add(classify(res));
      }
    }
    await Promise.all(payers.map((p) => payOne(p)));
  }
  log(`      Payment mode: ${payMode || 'none'}. Pay requests sent: ${stats.pay.total()}.`);

  // ---- 5. settle
  const settleSeconds = cfg.holdMinutes * 60 + cfg.settleExtraSeconds;
  log(`[5/6] Waiting for every hold to be paid or to expire (up to ${settleSeconds}s)...`);
  const settleDeadline = Date.now() + settleSeconds * 1000;
  let lastPrint = 0;
  let open = await store.openReservations(dealId);
  while (open > 0 && Date.now() < settleDeadline) {
    await sleep(2000);
    open = await store.openReservations(dealId);
    if (Date.now() - lastPrint > 10_000) { log(`      ...${open} reservation(s) still on hold or processing`); lastPrint = Date.now(); }
  }
  const settled = open === 0;

  // ---- 6. verify against the database
  log('[6/6] Checking the result in the database...');
  const deal = await store.getDeal(dealId);
  const byStatus = await store.reservationsByStatus(dealId);
  const units = (s) => (byStatus.find((x) => x.status === s) || { units: 0 }).units;
  const heldUnits = units('ACTIVE_HOLD') + units('PAYMENT_PENDING') + units('OFFERED');
  const soldUnits = units('CONFIRMED');
  const breaches = await store.limitBreaches(dealId, cfg.limit);
  const lowest = await store.lowestAvailable(dealId, deal.starting_stock);
  const doubles = await store.doubleCharges(dealId);
  const payStatus = await store.paymentsByStatus(dealId);
  const mismatch = await store.paymentMismatches(dealId);
  const recon = await http.call('GET', `/reports/reconciliation?deal_id=${dealId}`, { cookie: adminSession });
  const reconRow = recon.status === 200 && recon.body.data && recon.body.data[0];

  const clientBreaches = customers.filter((c) => c.createdQty > cfg.limit).length;
  const oversell = Math.max(0, heldUnits + soldUnits - deal.total_stock, -lowest);
  const invariantOk = deal.available_stock + deal.held_stock + deal.sold_stock === deal.total_stock;
  const countersMatch = deal.held_stock === heldUnits && deal.sold_stock === soldUnits;
  const nonNegative = deal.available_stock >= 0 && deal.held_stock >= 0 && deal.sold_stock >= 0;
  const reconciled = Boolean(reconRow) && reconRow.balanced === true && reconRow.differences.length === 0;

  const problems = [];
  if (!settled) problems.push(`${open} reservation(s) were still open when the wait ended`);
  if (oversell > 0) problems.push(`OVERSELL: ${oversell} unit(s)`);
  if (lowest < 0) problems.push(`available stock dropped to ${lowest} at some point`);
  if (breaches.length > 0 || clientBreaches > 0) problems.push(`LIMIT BREACH: ${Math.max(breaches.length, clientBreaches)} customer(s) over the limit`);
  if (doubles.length > 0) problems.push(`DOUBLE CHARGE: ${doubles.length} reservation(s) have more than one approved payment`);
  if (mismatch.confirmed_without_payment > 0 || mismatch.approved_not_confirmed > 0) {
    problems.push(`payment/reservation mismatch (confirmed without payment: ${mismatch.confirmed_without_payment}, approved but not confirmed: ${mismatch.approved_not_confirmed})`);
  }
  if (!invariantOk) problems.push('available + held + sold does not equal total');
  if (!countersMatch) problems.push('deal counters do not match the reservations');
  if (!nonNegative) problems.push('a stock counter is negative');
  if (!reconciled) problems.push('the reconciliation report does not balance');
  for (const v of stats.violations) problems.push(`client check: ${v}`);

  if (cfg.endDeal) await http.call('POST', `/deals/${dealId}/end`, { cookie: adminSession });

  const seconds = (performance.now() - started) / 1000;
  const lines = [];
  const out = (s = '') => lines.push(s);
  const table = (title, entries) => {
    out(title);
    if (entries.length === 0) out('  (none)');
    for (const [k, v] of entries) out(`  ${String(k).padEnd(46)} ${v}`);
  };

  out('');
  out('==================== LOAD TEST SUMMARY ====================');
  out(`Deal #${dealId}: ${cfg.stock} units, ${cfg.users} customers, limit ${cfg.limit} per customer, hold ${cfg.holdMinutes} min`);
  out(`Rush duration: ${burstSeconds.toFixed(1)}s   Total run: ${seconds.toFixed(0)}s   Seed: ${cfg.seed}`);
  out('');
  out(`Reserve requests sent:          ${stats.reserve.get('requests') + stats.reserve.get('early_attempt')}`);
  out(`Successful reservations:        ${stats.reserve.get('created')}   (${customers.reduce((n, c) => n + c.createdQty, 0)} units)`);
  out(`Customers with a reservation:   ${customers.filter((c) => c.reservations.length > 0).length}`);
  out('');
  table('Rejections by reason:', stats.rejections.entries());
  out('');
  table('Payment outcomes (what customers saw):', stats.pay.entries());
  out('');
  table('Payments in the database:', payStatus.map((x) => [x.status, x.n]));
  out('');
  table('Reservations in the database:', byStatus.map((x) => [x.status, `${x.reservations} reservations / ${x.units} units`]));
  out('');
  table('Edge cases exercised:', [
    ['double-clicked reserve requests (same key)', stats.notes.get('doubleSubmitPairs')],
    ['retries of a successful request (replay check)', stats.notes.get('replaysChecked')],
    ['responses replayed by the server', stats.notes.get('replayedResponses')],
    ['customers who tried to exceed the limit', stats.notes.get('greedyAttempts')],
    ['double-clicked pay requests', stats.notes.get('payDoublePairs')],
    ['pay retries after a decline', stats.notes.get('payRetriesAfterDecline')],
    ['network retries (same key)', stats.notes.get('networkRetries')],
    ['reservations left to expire (never paid)', stats.notes.get('reservationsNotPaying')],
  ]);
  out('');
  out(`Final stock:  available ${deal.available_stock}   held ${deal.held_stock}   sold ${deal.sold_stock}   total ${deal.total_stock}`);
  out(`  available + held + sold = ${deal.available_stock + deal.held_stock + deal.sold_stock}  ${invariantOk ? 'OK' : 'BROKEN'}`);
  out(`  lowest available stock ever recorded in the ledger: ${lowest}`);
  out('');
  out(`Oversell count:                 ${oversell}`);
  out(`Customer-limit breach count:    ${Math.max(breaches.length, clientBreaches)}`);
  out(`Double-charged reservations:    ${doubles.length}`);
  out(`Duplicate reservations (double-click / retry checks): ${stats.violations.filter((v) => /double-click|retry/.test(v)).length}`);
  out(`Reconciliation:                 ${reconciled ? 'BALANCED (counters = starting stock + ledger = reservations)' : 'DOES NOT BALANCE'}`);
  out('');
  out(problems.length === 0 ? 'RESULT: PASS. Zero oversells, zero limit breaches, ledger balanced.' : `RESULT: FAIL\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  out('===========================================================');
  log(lines.join('\n'));

  return { pass: problems.length === 0, problems, dealId, oversell, breaches: breaches.length, deal };
}

// ---------------------------------------------------------------- real database store (uses the pg driver)
function createPgStore(databaseUrl) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const rows = async (sql, params) => (await pool.query(sql, params)).rows;
  return {
    async createCustomers(n, bcryptCost) {
      const bcrypt = require('bcrypt');
      const hash = await bcrypt.hash('Load@12345', bcryptCost); // one hash for every load-test account
      await pool.query(SQL.seedUsers, [n, hash]);
      return rows(SQL.createSessions, [n]);
    },
    async getDeal(id) {
      const [d] = await rows(SQL.deal, [id]);
      return d;
    },
    async openReservations(id) { return (await rows(SQL.openReservations, [id]))[0].n; },
    reservationsByStatus: (id) => rows(SQL.reservationsByStatus, [id]),
    limitBreaches: (id, limit) => rows(SQL.limitBreaches, [id, limit]),
    async lowestAvailable(id, starting) { return (await rows(SQL.lowestAvailable, [id, starting]))[0].lowest; },
    doubleCharges: (id) => rows(SQL.doubleCharges, [id]),
    paymentsByStatus: (id) => rows(SQL.paymentsByStatus, [id]),
    async paymentMismatches(id) { return (await rows(SQL.paymentMismatches, [id]))[0]; },
    close: () => pool.end(),
  };
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(`DealDrop load test. Settings (environment variables, defaults in brackets):
  LOAD_USERS [1000]  LOAD_STOCK [50]  LOAD_LIMIT [2]  LOAD_HOLD_MINUTES [1]
  LOAD_GO_LIVE_SECONDS [12]  LOAD_PAY_RATE [0.7]  LOAD_PAYMENTS [auto|random|cards]
  LOAD_SEED [42]  LOAD_END_DEAL [true]  LOAD_BASE_URL [http://127.0.0.1:4000]`);
    return 0;
  }
  const cfg = readConfig();
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Run this inside the api container: docker compose exec api node scripts/loadgen.js');
  const store = createPgStore(process.env.DATABASE_URL);
  try {
    const result = await runLoadTest({ cfg, store, http: createHttp(cfg.baseUrl) });
    return result.pass ? 0 : 1;
  } finally {
    await store.close();
  }
}

module.exports = { runLoadTest, readConfig, createHttp, SQL, mulberry32, CARDS };

if (require.main === module) {
  main().then((code) => process.exit(code), (err) => { console.error(`Load test could not run: ${err.message}`); process.exit(2); });
}
