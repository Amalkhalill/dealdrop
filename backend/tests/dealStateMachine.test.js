'use strict';

// Pure unit test: no database, no HTTP. Checks every one of the 25 (from, to) pairs.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const AppError = require('../src/errors/AppError');
const { DEAL_STATUS } = require('../src/domain/constants');
const { canTransition, assertTransition, isEditable, EDITABLE_STATUSES } = require('../src/domain/dealStateMachine');
const { can } = require('../src/policies');

const ALL = Object.values(DEAL_STATUS);

// The designed transitions, nothing more.
const ALLOWED = [
  ['DRAFT', 'SCHEDULED'],
  ['SCHEDULED', 'DRAFT'],
  ['SCHEDULED', 'LIVE'],
  ['LIVE', 'SOLD_OUT'],
  ['SOLD_OUT', 'LIVE'],
  ['LIVE', 'ENDED'],
  ['SOLD_OUT', 'ENDED'],
];

test('exactly the 7 designed transitions are allowed; the other 18 pairs are rejected', () => {
  let allowedCount = 0;
  for (const from of ALL) {
    for (const to of ALL) {
      const expected = ALLOWED.some(([a, b]) => a === from && b === to);
      assert.equal(canTransition(from, to), expected, `${from} -> ${to}`);
      if (expected) allowedCount += 1;
    }
  }
  assert.equal(allowedCount, 7);
  assert.equal(ALL.length * ALL.length - allowedCount, 18);
});

test('ENDED is final: nothing can leave it', () => {
  for (const to of ALL) assert.equal(canTransition('ENDED', to), false);
});

test('a deal cannot move to the state it is already in', () => {
  for (const status of ALL) assert.equal(canTransition(status, status), false);
});

test('a deal cannot skip steps (DRAFT -> LIVE, DRAFT -> ENDED, SCHEDULED -> ENDED, SCHEDULED -> SOLD_OUT)', () => {
  for (const [from, to] of [['DRAFT', 'LIVE'], ['DRAFT', 'ENDED'], ['SCHEDULED', 'ENDED'], ['SCHEDULED', 'SOLD_OUT']]) {
    assert.equal(canTransition(from, to), false, `${from} -> ${to}`);
  }
});

test('assertTransition throws a 409 INVALID_STATE AppError for an illegal move and returns quietly for a legal one', () => {
  assert.doesNotThrow(() => assertTransition('DRAFT', 'SCHEDULED'));
  assert.throws(
    () => assertTransition('LIVE', 'DRAFT'),
    (err) => err instanceof AppError && err.status === 409 && err.code === 'INVALID_STATE' && /LIVE to DRAFT/.test(err.message),
  );
});

test('only DRAFT and SCHEDULED deals are editable, and the policy layer agrees for every status', () => {
  assert.deepEqual([...EDITABLE_STATUSES].sort(), ['DRAFT', 'SCHEDULED']);
  const admin = { id: 1, role: 'admin' };
  for (const status of ALL) {
    const decision = can(admin, 'deals:edit', { id: 1, created_by: 2, status });
    assert.equal(decision.allowed, isEditable(status), `policy and state machine disagree for ${status}`);
  }
});