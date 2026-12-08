'use strict';

// Pure tests of the real-time hub: no database, no HTTP. A fake "listener" plays PostgreSQL and
// fake response objects play the browsers.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHub } = require('../src/realtime/hub');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function fakeRes() {
  const res = { chunks: [], writableEnded: false, destroyed: false, writableLength: 0 };
  res.write = (t) => { res.chunks.push(t); return true; };
  res.end = () => { res.writableEnded = true; };
  res.events = () => res.chunks.join('').split('\n\n').filter((c) => c && !c.startsWith(':') && !c.startsWith('retry')).map((c) => {
    const [e, d] = c.split('\n'); return { event: e.slice(7), data: JSON.parse(d.slice(6)) };
  });
  return res;
}

// A fake database listener: remembers the handlers so the test can "send NOTIFY".
function fakeDb() {
  const db = { connects: 0, fail: 0, handlers: null, closed: false };
  db.connect = async (handlers) => {
    db.connects += 1;
    if (db.fail > 0) { db.fail -= 1; throw new Error('database down'); }
    db.handlers = handlers;
    return { close: async () => { db.closed = true; } };
  };
  db.notify = (channel, payload) => db.handlers.onNotification(channel, typeof payload === 'string' ? payload : JSON.stringify(payload));
  db.drop = () => db.handlers.onClose(new Error('connection reset'));
  return db;
}

async function setup(options = {}) {
  const db = fakeDb();
  const sessions = new Map();
  const hub = createHub({
    connect: db.connect,
    validateSession: async (id) => (sessions.has(id) ? sessions.get(id) : { id: 1 }),
    heartbeatMs: 20, coalesceMs: 30, maxPerUser: 3, reconnectMinMs: 10, reconnectMaxMs: 40, ...options,
  });
  await hub.start();
  return { db, hub, sessions };
}
const join = (hub, userId, sessionId = `s${userId}`) => { const res = fakeRes(); hub.add({ userId, sessionId, res }); return res; };

test('a new stream gets a ready event with the user id', async () => {
  const { hub } = await setup();
  const res = join(hub, 7);
  assert.deepEqual(res.events().map((e) => e.event), ['ready']);
  assert.equal(res.events()[0].data.user_id, 7);
  await hub.stop();
});

test('deal announcements reach every connected stream', async () => {
  const { hub, db } = await setup();
  const a = join(hub, 1); const b = join(hub, 2);
  db.notify('dd_deal', { id: 5, status: 'LIVE', available_stock: 9 });
  for (const r of [a, b]) assert.deepEqual(r.events().filter((e) => e.event === 'deal').map((e) => e.data.available_stock), [9]);
  await hub.stop();
});

test('a burst of changes to one deal is merged: first at once, then only the newest state', async () => {
  const { hub, db } = await setup({ coalesceMs: 60 });
  const res = join(hub, 1);
  for (let n = 10; n >= 1; n -= 1) db.notify('dd_deal', { id: 5, status: 'LIVE', available_stock: n });
  assert.deepEqual(res.events().filter((e) => e.event === 'deal').map((e) => e.data.available_stock), [10], 'first goes out immediately');
  await sleep(120);
  assert.deepEqual(res.events().filter((e) => e.event === 'deal').map((e) => e.data.available_stock), [10, 1], 'then only the latest');
  db.notify('dd_deal', { id: 6, status: 'LIVE', available_stock: 3 }); // another deal is not delayed by deal 5
  assert.equal(res.events().filter((e) => e.event === 'deal').pop().data.id, 6);
  await hub.stop();
});

test('private events go only to the owner (all their tabs), never to other users, and the user id is not leaked', async () => {
  const { hub, db } = await setup();
  const tab1 = join(hub, 1, 's1a'); const tab2 = join(hub, 1, 's1b'); const other = join(hub, 2);
  db.notify('dd_user', { user_id: 1, type: 'notification', id: 4, kind: 'OFFER_RECEIVED' });
  for (const t of [tab1, tab2]) {
    const ev = t.events().filter((e) => e.event === 'user');
    assert.equal(ev.length, 1);
    assert.deepEqual(ev[0].data, { type: 'notification', id: 4, kind: 'OFFER_RECEIVED' });
  }
  assert.equal(other.events().filter((e) => e.event === 'user').length, 0);
  db.notify('dd_user', { user_id: 99, type: 'reservation', id: 1 }); // nobody connected: dropped quietly
  await hub.stop();
});

test('garbage from the database is ignored and does not break later events', async () => {
  const { hub, db } = await setup();
  const res = join(hub, 1);
  db.notify('dd_deal', 'not json');
  db.notify('dd_deal', { id: 'x' });
  db.notify('dd_user', { type: 'reservation' });
  db.notify('other_channel', { id: 1 });
  db.notify('dd_deal', { id: 2, status: 'LIVE' });
  assert.deepEqual(res.events().filter((e) => e.event === 'deal').map((e) => e.data.id), [2]);
  await hub.stop();
});

test('more than the allowed number of streams per user closes the oldest one', async () => {
  const { hub } = await setup();
  const first = join(hub, 1, 'a'); const second = join(hub, 1, 'b'); join(hub, 1, 'c');
  assert.equal(first.writableEnded, false);
  join(hub, 1, 'd');
  assert.equal(first.writableEnded, true);
  assert.equal(first.events().pop().event, 'bye');
  assert.equal(second.writableEnded, false);
  assert.equal(hub.stats().clients, 3);
  await hub.stop();
});

test('heartbeat: a stream whose session ended (logout, deactivated user) is closed; the others stay', async () => {
  const { hub, sessions } = await setup();
  const gone = join(hub, 1, 'dead'); const alive = join(hub, 2, 'ok');
  sessions.set('dead', null);
  await sleep(80);
  assert.equal(gone.writableEnded, true);
  assert.equal(gone.events().pop().event, 'logout');
  assert.equal(alive.writableEnded, false);
  assert.ok(alive.chunks.some((c) => c.startsWith(': ping')), 'heartbeat comments are sent');
  await hub.stop();
});

test('a database error during the session check keeps the stream open', async () => {
  const { hub } = await setup({ validateSession: async () => { throw new Error('db hiccup'); } });
  const res = join(hub, 1);
  await sleep(80);
  assert.equal(res.writableEnded, false);
  await hub.stop();
});

test('listener lost: the hub reconnects with backoff and tells every stream to resync (not on the very first connect)', async () => {
  const { hub, db } = await setup();
  const res = join(hub, 1);
  assert.equal(res.events().some((e) => e.event === 'resync'), false);
  db.fail = 2; // the next two connection attempts fail
  db.drop();
  await sleep(250);
  assert.equal(db.connects, 4, '1 initial + 2 failed + 1 successful');
  assert.equal(res.events().filter((e) => e.event === 'resync').length, 1);
  db.notify('dd_deal', { id: 3, status: 'LIVE' }); // events flow again
  assert.equal(res.events().filter((e) => e.event === 'deal').length, 1);
  await hub.stop();
});

test('a slow browser (huge unsent buffer) is dropped instead of waited for', async () => {
  const { hub, db } = await setup();
  const slow = join(hub, 1); const fine = join(hub, 2);
  slow.writableLength = 10 * 1024 * 1024;
  db.notify('dd_deal', { id: 1, status: 'LIVE' });
  assert.equal(slow.writableEnded, true);
  assert.equal(fine.writableEnded, false);
  await hub.stop();
});

test('stop() says goodbye to every stream, closes the listener and stops reconnecting', async () => {
  const { hub, db } = await setup();
  const res = join(hub, 1);
  await hub.stop();
  assert.equal(res.writableEnded, true);
  assert.equal(res.events().pop().data.reason, 'server_shutdown');
  assert.equal(db.closed, true);
  const before = db.connects;
  await sleep(100);
  assert.equal(db.connects, before);
  assert.equal(hub.stats().clients, 0);
});
