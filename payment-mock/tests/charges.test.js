'use strict';

// The charge store (idempotency, delayed approval, cancel, refund) against a real SQLite database
// held in memory. Uses better-sqlite3 (what the service uses); falls back to Node's built-in
// SQLite only so the test can also run where better-sqlite3 is not installed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createStore } = require('../src/charges');

function openMemoryDb() {
  try {
    const Database = require('better-sqlite3');
    return new Database(':memory:');
  } catch (e) {
    const { DatabaseSync } = require('node:sqlite');
    return new DatabaseSync(':memory:');
  }
}

const SCHEMA = `
  CREATE TABLE charges (
    idempotency_key TEXT PRIMARY KEY, reservation_id TEXT NOT NULL, amount NUMERIC NOT NULL,
    card_last4 TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','approved','declined','rejected','cancelled','refunded')),
    final_status TEXT CHECK (final_status IS NULL OR final_status IN ('approved','declined','rejected')),
    failure_reason TEXT, created_at TEXT NOT NULL, completes_at TEXT, refunded_at TEXT)`;

function setup() {
  const db = openMemoryDb();
  db.exec(SCHEMA);
  const clock = { t: new Date('2026-12-07T10:00:00Z') };
  const store = createStore(db, { noResponseMs: 15000, now: () => clock.t });
  const advance = (ms) => { clock.t = new Date(clock.t.getTime() + ms); };
  return { db, store, advance };
}
const input = (key, kind = 'approved', extra = {}) => ({
  key, reservationId: '7', amount: 60, cardLast4: '4242', outcome: { kind, ...extra },
});

test('same idempotency key twice: ONE charge, the second call returns the original', () => {
  const { db, store } = setup();
  assert.equal(store.create(input('k1')).created, true);
  const second = store.create(input('k1', 'declined', { failure_reason: 'insufficient_funds' }));
  assert.equal(second.created, false);
  assert.equal(second.charge.status, 'approved', 'the original result wins');
  assert.equal(db.prepare('SELECT count(*) AS n FROM charges').get().n, 1);
});

test('declined and rejected are stored with their reason', () => {
  const { store } = setup();
  assert.equal(store.create(input('d', 'declined', { failure_reason: 'insufficient_funds' })).charge.failure_reason, 'insufficient_funds');
  assert.equal(store.create(input('r', 'rejected', { failure_reason: 'invalid_card' })).charge.status, 'rejected');
});

test('the silent card is pending first and becomes approved after 15 seconds', () => {
  const { store, advance } = setup();
  assert.equal(store.create(input('s', 'delayed_approval')).charge.status, 'pending');
  advance(14999);
  assert.equal(store.get('s').status, 'pending');
  advance(1);
  assert.equal(store.get('s').status, 'approved');
});

test('cancel: stops a pending charge for good; too late for an approved one', () => {
  const { store, advance } = setup();
  store.create(input('p', 'delayed_approval'));
  const cancelled = store.cancel('p');
  assert.equal(cancelled.applied, true);
  assert.equal(cancelled.charge.status, 'cancelled');
  advance(60000);
  assert.equal(store.get('p').status, 'cancelled', 'a cancelled charge never becomes approved');

  store.create(input('a'));
  const late = store.cancel('a');
  assert.equal(late.applied, false);
  assert.equal(late.charge.status, 'approved');
  assert.equal(store.cancel('missing'), null);
});

test('refund: only approved charges, and repeating it is harmless', () => {
  const { store } = setup();
  store.create(input('a'));
  assert.equal(store.refund('a').charge.status, 'refunded');
  assert.equal(store.refund('a').ok, true, 'second refund answers ok again');
  store.create(input('d', 'declined', { failure_reason: 'insufficient_funds' }));
  assert.equal(store.refund('d').ok, false);
  assert.equal(store.refund('missing'), null);
});

test('the public view never contains a card number, only the last 4 digits', () => {
  const { store } = setup();
  const view = store.view(store.create(input('v')).charge);
  assert.equal(view.card_last4, '4242');
  assert.equal(view.amount, '60.00');
  assert.ok(!JSON.stringify(view).includes('4242424242424242'));
});
