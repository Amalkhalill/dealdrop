import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRealtimeClient, matchesTopic, mergeDeal, RETRY_DELAYS_MS } from '../src/lib/realtimeClient.js';

// A fake EventSource: the test plays the server.
class FakeES {
  static instances = [];
  constructor(url, opts) { this.url = url; this.opts = opts; this.readyState = 0; this.handlers = {}; this.closed = false; FakeES.instances.push(this); }
  addEventListener(name, fn) { this.handlers[name] = fn; }
  close() { this.closed = true; this.readyState = 2; }
  send(name, data) { this.handlers[name]({ data: JSON.stringify(data) }); }
  fail(readyState) { this.readyState = readyState; this.onerror(); }
}
const last = () => FakeES.instances[FakeES.instances.length - 1];

function setup(extra = {}) {
  FakeES.instances = [];
  const timers = [];
  const events = [];
  const client = createRealtimeClient({
    EventSourceImpl: FakeES,
    schedule: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    cancel: (t) => { t.cancelled = true; },
    ...extra,
  });
  client.subscribe((e) => events.push(e));
  return { client, timers, events };
}

test('start opens one credentialed EventSource and the ready event makes the status "open"', () => {
  const { client, events } = setup();
  client.start();
  client.start(); // a second start does nothing
  assert.equal(FakeES.instances.length, 1);
  assert.equal(last().url, '/api/events');
  assert.equal(last().opts.withCredentials, true);
  assert.equal(client.getStatus(), 'connecting');
  last().send('ready', { user_id: 1 });
  assert.equal(client.getStatus(), 'open');
  assert.deepEqual(events.filter((e) => e.type === 'status').map((e) => e.status), ['connecting', 'open']);
  assert.equal(events.some((e) => e.type === 'resync'), false, 'the first open is not a resync');
});

test('deal and user events are passed on; broken JSON is ignored', () => {
  const { client, events } = setup();
  client.start();
  last().send('ready', {});
  last().send('deal', { id: 5, available_stock: 3 });
  last().send('user', { type: 'notification', id: 9 });
  last().handlers.deal({ data: '{not json' });
  assert.deepEqual(events.filter((e) => e.type === 'deal').map((e) => e.data.id), [5]);
  assert.deepEqual(events.filter((e) => e.type === 'user').map((e) => e.data.type), ['notification']);
});

test('after an interruption, the next ready triggers a resync (events may have been missed)', () => {
  const { client, events } = setup();
  client.start();
  last().send('ready', {});
  last().fail(0); // the browser is retrying by itself (CONNECTING)
  assert.equal(client.getStatus(), 'connecting');
  last().send('ready', {}); // same EventSource object reconnected
  assert.equal(client.getStatus(), 'open');
  assert.equal(events.filter((e) => e.type === 'resync').length, 1);
});

test('when the browser gives up (HTTP error) we retry with growing delays, then recover', () => {
  const { client, timers } = setup();
  client.start();
  last().fail(2);
  assert.equal(FakeES.instances[0].closed, true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, RETRY_DELAYS_MS[0]);
  timers[0].fn(); // time passes: a new EventSource
  assert.equal(FakeES.instances.length, 2);
  last().fail(2);
  assert.equal(timers[1].ms, RETRY_DELAYS_MS[1]);
  timers[1].fn();
  last().send('ready', {});
  last().fail(2);
  assert.equal(timers[2].ms, RETRY_DELAYS_MS[0], 'a successful connection resets the delays');
});

test('logout from the server stops everything for good and tells the app', () => {
  let ended = 0;
  const { client, timers } = setup({ onSessionEnded: () => { ended += 1; } });
  client.start();
  last().send('ready', {});
  last().send('logout', { reason: 'session_ended' });
  assert.equal(ended, 1);
  assert.equal(client.getStatus(), 'closed');
  assert.equal(last().closed, true);
  last().onerror?.(); // nothing happens
  assert.equal(timers.length, 0);
});

test('"too many connections" stops this tab (otherwise tabs would kick each other forever); "server shutdown" does not', () => {
  const a = setup();
  a.client.start();
  last().send('ready', {});
  last().send('bye', { reason: 'too_many_connections' });
  assert.equal(a.client.getStatus(), 'closed');

  const b = setup();
  b.client.start();
  last().send('ready', {});
  last().send('bye', { reason: 'server_shutdown' });
  assert.equal(b.client.getStatus(), 'open', 'still open: the browser reconnects by itself');
});

test('stop closes the stream, cancels a pending retry and returns to idle', () => {
  const { client, timers } = setup();
  client.start();
  last().fail(2);
  client.stop();
  assert.equal(timers[0].cancelled, true);
  assert.equal(client.getStatus(), 'idle');
  client.start(); // can be started again (new login)
  assert.equal(client.getStatus(), 'connecting');
});

test('without EventSource support (old browser) nothing crashes and the status stays idle', () => {
  const { client } = setup({ EventSourceImpl: undefined });
  client.start();
  assert.equal(client.getStatus(), 'idle');
});

test('topics: deal / deal:id / user / user:kind / user:kind@dealId', () => {
  const deal = { type: 'deal', data: { id: 5 } };
  assert.equal(matchesTopic('deal', deal), true);
  assert.equal(matchesTopic('deal:5', deal), true);
  assert.equal(matchesTopic('deal:6', deal), false);
  assert.equal(matchesTopic('user', deal), false);

  const wl = { type: 'user', data: { type: 'waitlist', id: 1, deal_id: 5 } };
  assert.equal(matchesTopic('user', wl), true);
  assert.equal(matchesTopic('user:waitlist', wl), true);
  assert.equal(matchesTopic('user:reservation', wl), false);
  assert.equal(matchesTopic('user:waitlist@5', wl), true);
  assert.equal(matchesTopic('user:waitlist@6', wl), false);
  assert.equal(matchesTopic('deal', wl), false);
  assert.equal(matchesTopic('deal', { type: 'resync' }), false);
  assert.equal(matchesTopic('deal', null), false);
});

test('mergeDeal copies only the announced fields; a draft payload changes just the status', () => {
  const deal = { id: 5, title: 'T', available_stock: 9, total_stock: 10, status: 'LIVE', deal_price: '5.00' };
  assert.deepEqual(mergeDeal(deal, { id: 5, status: 'SOLD_OUT', available_stock: 0 }), { ...deal, status: 'SOLD_OUT', available_stock: 0 });
  assert.deepEqual(mergeDeal(deal, { id: 5, status: 'DRAFT' }), { ...deal, status: 'DRAFT' });
  assert.equal(deal.available_stock, 9, 'the original is not changed');
});
