'use strict';

// Pure unit tests: which card does what? Run anywhere: node --test tests/outcome.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { decideOutcome, normalizeCard, last4 } = require('../src/outcome');

test('the three test cards', () => {
  assert.deepEqual(decideOutcome('4242 4242 4242 4242'), { kind: 'approved' });
  assert.deepEqual(decideOutcome('4000 0000 0000 0002'), { kind: 'declined', failure_reason: 'insufficient_funds' });
  assert.deepEqual(decideOutcome('4000-0000-0000-0119'), { kind: 'delayed_approval' });
});

test('any other card is rejected as invalid', () => {
  assert.deepEqual(decideOutcome('1234 5678 9012 3456'), { kind: 'rejected', failure_reason: 'invalid_card' });
  assert.deepEqual(decideOutcome('4242 4242 4242 4243'), { kind: 'rejected', failure_reason: 'invalid_card' });
});

test('helpers keep only digits and expose only the last 4', () => {
  assert.equal(normalizeCard('4242 4242-4242 4242'), '4242424242424242');
  assert.equal(last4('4000 0000 0000 0119'), '0119');
});

test('random mode needs BOTH switches; otherwise the card decides', () => {
  const base = { declineRate: 0.5, timeoutRate: 0.25 };
  // switch on in the mock but not requested by the caller -> card decides
  assert.deepEqual(decideOutcome('4242424242424242', { ...base, randomMode: true, randomRequested: false, rng: () => 0 }), { kind: 'approved' });
  // requested by the caller but not enabled in the mock -> card decides
  assert.deepEqual(decideOutcome('4000000000000002', { ...base, randomMode: false, randomRequested: true, rng: () => 0 }), { kind: 'declined', failure_reason: 'insufficient_funds' });
});

test('random mode draws timeout, decline, approve by the configured rates', () => {
  const opts = { randomMode: true, randomRequested: true, declineRate: 0.5, timeoutRate: 0.25 };
  assert.deepEqual(decideOutcome('x', { ...opts, rng: () => 0.1 }), { kind: 'delayed_approval' });
  assert.deepEqual(decideOutcome('x', { ...opts, rng: () => 0.5 }), { kind: 'declined', failure_reason: 'random_decline' });
  assert.deepEqual(decideOutcome('x', { ...opts, rng: () => 0.9 }), { kind: 'approved' });
});
