'use strict';

// Pure unit test of the waitlist rules (no database, no HTTP).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideJoin, decideLimit } = require('../src/domain/waitlistRules');
const { WAITLIST_STATUS, RESERVATION_STATUS } = require('../src/domain/constants');

test('decideJoin: only a SOLD_OUT deal that has not ended accepts waitlist members', () => {
  assert.deepEqual(decideJoin({ status: 'SOLD_OUT', not_over: true }), { ok: true });
});

test('decideJoin: a LIVE deal with stock says "reserve instead" (STOCK_AVAILABLE)', () => {
  const d = decideJoin({ status: 'LIVE', not_over: true });
  assert.equal(d.ok, false);
  assert.equal(d.status, 409);
  assert.equal(d.code, 'STOCK_AVAILABLE');
});

test('decideJoin: scheduled, ended, or past its end time -> DEAL_NOT_LIVE', () => {
  for (const deal of [
    { status: 'SCHEDULED', not_over: true },
    { status: 'ENDED', not_over: false },
    { status: 'SOLD_OUT', not_over: false }, // sold out but the end time just passed (worker has not flipped it yet)
    { status: 'LIVE', not_over: false },
    { status: 'DRAFT', not_over: true },
  ]) {
    const d = decideJoin(deal);
    assert.equal(d.ok, false, JSON.stringify(deal));
    assert.equal(d.code, 'DEAL_NOT_LIVE', JSON.stringify(deal));
  }
});

test('decideLimit: joining asks for one more unit, so used + 1 must stay within the limit', () => {
  assert.deepEqual(decideLimit({ used: 0, limit: 2 }), { ok: true });
  assert.deepEqual(decideLimit({ used: 1, limit: 2 }), { ok: true });
  const d = decideLimit({ used: 2, limit: 2 });
  assert.equal(d.ok, false);
  assert.equal(d.status, 409);
  assert.equal(d.code, 'LIMIT_REACHED');
  assert.deepEqual(d.details, [{ limit: 2, already_reserved: 2, requested: 1 }]);
});

test('constants: the new statuses exist and match the database CHECK values', () => {
  assert.equal(RESERVATION_STATUS.OFFERED, 'OFFERED');
  assert.deepEqual(Object.values(WAITLIST_STATUS).sort(), ['ACCEPTED', 'CANCELLED', 'CLOSED', 'MISSED', 'OFFERED', 'WAITING']);
});
