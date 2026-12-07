'use strict';

// Self-test of scripts/loadgen.js. It needs NO database and NO running API: the script is
// pointed at a small in-memory fake that obeys the same rules (limit, stock, idempotency keys).
//   1. A correct fake  -> the script must report PASS.
//   2. A fake with a deliberate overselling bug -> the script must report FAIL.
// The second test matters most: it proves the load test really can catch an oversell.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { runLoadTest, readConfig, createHttp } = require('../scripts/loadgen');

const ACTIVE = ['ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED'];

function createFake({ oversellBug = false } = {}) {
  const st = { deal: null, res: [], idem: new Map(), pays: [], nextId: 1 };
  const send = (r, code, body, headers = {}) => { r.writeHead(code, { 'content-type': 'application/json', ...headers }); r.end(body == null ? '' : JSON.stringify(body)); };
  const fail = (r, code, error) => send(r, code, { error: { code: error, message: error } });
  const confirm = (x) => { x.status = 'CONFIRMED'; st.deal.held_stock -= x.quantity; st.deal.sold_stock += x.quantity; st.pays.push({ s: 'APPROVED' }); };

  const tick = setInterval(() => { // plays the worker: go-live, and expiry of holds after 3 seconds
    if (!st.deal) return;
    if (st.deal.status === 'SCHEDULED' && Date.now() >= st.deal.goLiveMs) st.deal.status = 'LIVE';
    for (const x of st.res) {
      if (x.status === 'ACTIVE_HOLD' && Date.now() > x.expires) {
        x.status = 'EXPIRED'; st.deal.available_stock += x.quantity; st.deal.held_stock -= x.quantity;
        if (st.deal.status === 'SOLD_OUT') st.deal.status = 'LIVE';
      }
    }
  }, 50);

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const path = req.url.split('?')[0];
      const cookie = (req.headers.cookie || '').split('=')[1];
      let m;
      if (path === '/auth/login') return send(res, 200, { user: {} }, { 'set-cookie': 'dealdrop_session=admin; Path=/; HttpOnly' });
      if (path === '/deals') {
        st.deal = { status: 'DRAFT', total_stock: body.total_stock, starting_stock: body.total_stock, available_stock: body.total_stock, held_stock: 0, sold_stock: 0, per_customer_limit: body.per_customer_limit, goLiveMs: new Date(body.go_live_at).getTime() };
        return send(res, 201, { deal: { id: 1 } });
      }
      if (path === '/deals/1/schedule') { st.deal.status = 'SCHEDULED'; return send(res, 200, { deal: {} }); }
      if (path === '/deals/1/end') { st.deal.status = 'ENDED'; return send(res, 200, {}); }
      if (path === '/reports/reconciliation') return send(res, 200, { balanced: true, data: [{ balanced: true, differences: [] }] });
      if (path === '/deals/1/reservations') {
        const key = `${cookie}|${req.headers['idempotency-key']}`;
        if (st.idem.has(key)) return send(res, 201, st.idem.get(key), { 'idempotent-replayed': 'true' });
        if (!['LIVE', 'SOLD_OUT'].includes(st.deal.status)) return fail(res, 409, 'DEAL_NOT_LIVE');
        const mine = st.res.filter((x) => x.cookie === cookie && ACTIVE.includes(x.status)).reduce((a, x) => a + x.quantity, 0);
        if (mine + body.quantity > st.deal.per_customer_limit) return fail(res, 409, 'LIMIT_REACHED');
        if (!oversellBug && st.deal.available_stock < body.quantity) return fail(res, 409, st.deal.available_stock === 0 ? 'SOLD_OUT' : 'INSUFFICIENT_STOCK');
        st.deal.available_stock -= body.quantity; st.deal.held_stock += body.quantity;
        if (st.deal.available_stock === 0) st.deal.status = 'SOLD_OUT';
        const r = { id: st.nextId++, cookie, quantity: body.quantity, status: 'ACTIVE_HOLD', expires: Date.now() + 3000 };
        st.res.push(r);
        const answer = { reservation: { id: r.id } };
        st.idem.set(key, answer);
        return send(res, 201, answer);
      }
      if ((m = path.match(/^\/reservations\/(\d+)\/pay$/))) {
        const r = st.res.find((x) => x.id === Number(m[1]));
        if (body.payment_mode === 'random') return fail(res, 403, 'RANDOM_PAYMENTS_DISABLED');
        if (r.status !== 'ACTIVE_HOLD') return fail(res, 409, 'HOLD_EXPIRED');
        if (body.card_number === '4000000000000002') { st.pays.push({ s: 'DECLINED' }); return fail(res, 402, 'PAYMENT_DECLINED'); }
        if (body.card_number === '4000000000000119') { r.status = 'PAYMENT_PENDING'; setTimeout(() => confirm(r), 800); return send(res, 202, {}); }
        confirm(r); return send(res, 200, {});
      }
      return fail(res, 404, 'NOT_FOUND');
    });
  });

  const units = (list) => st.res.filter((x) => list.includes(x.status)).reduce((a, x) => a + x.quantity, 0);
  const store = {
    createCustomers: async (n) => Array.from({ length: n }, (_, i) => ({ id: `u${i}`, user_id: i + 1 })),
    getDeal: async () => ({ ...st.deal }),
    openReservations: async () => st.res.filter((x) => ['ACTIVE_HOLD', 'PAYMENT_PENDING'].includes(x.status)).length,
    reservationsByStatus: async () => {
      const by = {};
      for (const x of st.res) { by[x.status] = by[x.status] || { status: x.status, reservations: 0, units: 0 }; by[x.status].reservations += 1; by[x.status].units += x.quantity; }
      return Object.values(by);
    },
    limitBreaches: async (_id, limit) => {
      const by = {};
      for (const x of st.res) if (ACTIVE.includes(x.status)) by[x.cookie] = (by[x.cookie] || 0) + x.quantity;
      return Object.entries(by).filter(([, v]) => v > limit);
    },
    lowestAvailable: async (_id, starting) => Math.min(starting, st.deal.available_stock),
    doubleCharges: async () => [],
    paymentsByStatus: async () => { const by = {}; for (const p of st.pays) by[p.s] = (by[p.s] || 0) + 1; return Object.entries(by).map(([status, n]) => ({ status, n })); },
    paymentMismatches: async () => ({ confirmed_without_payment: 0, approved_not_confirmed: 0 }),
  };
  return { server, store, stop: () => { clearInterval(tick); server.closeAllConnections(); server.close(); }, units };
}

async function runAgainst(fake) {
  await new Promise((resolve) => fake.server.listen(0, '127.0.0.1', resolve));
  const cfg = readConfig({
    LOAD_BASE_URL: `http://127.0.0.1:${fake.server.address().port}`, LOAD_USERS: '250', LOAD_STOCK: '50',
    LOAD_GO_LIVE_SECONDS: '2', LOAD_HOLD_MINUTES: '1', LOAD_SETTLE_EXTRA_SECONDS: '-50', // waits at most 10 s
  });
  try { return await runLoadTest({ cfg, store: fake.store, http: createHttp(cfg.baseUrl), log: () => {} }); } finally { fake.stop(); }
}

test('load script reports PASS when the system behaves (250 customers, 50 units)', async () => {
  const fake = createFake();
  const result = await runAgainst(fake);
  assert.deepEqual(result.problems, []);
  assert.equal(result.pass, true);
  assert.equal(result.oversell, 0);
  assert.equal(result.breaches, 0);
});

test('load script reports FAIL when the system oversells (proves it can catch a bug)', async () => {
  const fake = createFake({ oversellBug: true });
  const result = await runAgainst(fake);
  assert.equal(result.pass, false);
  assert.ok(result.oversell > 0, 'the oversell must be detected');
  assert.ok(result.problems.some((p) => /OVERSELL/.test(p)));
});
