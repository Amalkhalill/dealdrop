'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { canonicalJson, hashRequest } = require('../src/domain/idempotency');
const { withRetry, isRetryable } = require('../src/db/retry');

// ---------------------------------------------------------------- request hash
test('canonicalJson ignores key order', () => {
  assert.equal(canonicalJson({ a: 1, b: { d: 4, c: 3 } }), canonicalJson({ b: { c: 3, d: 4 }, a: 1 }));
  assert.equal(canonicalJson({ list: [1, 2] }), '{"list":[1,2]}');
});

test('hashRequest: same request -> same 64-character hash', () => {
  const a = hashRequest({ endpoint: 'reserve', targetId: 7, payload: { quantity: 2 } });
  const b = hashRequest({ endpoint: 'reserve', targetId: 7, payload: { quantity: 2 } });
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test('hashRequest: a different quantity, deal or endpoint is a different request', () => {
  const base = hashRequest({ endpoint: 'reserve', targetId: 7, payload: { quantity: 2 } });
  assert.notEqual(base, hashRequest({ endpoint: 'reserve', targetId: 7, payload: { quantity: 3 } }));
  assert.notEqual(base, hashRequest({ endpoint: 'reserve', targetId: 8, payload: { quantity: 2 } }));
  assert.notEqual(base, hashRequest({ endpoint: 'pay', targetId: 7, payload: { quantity: 2 } }));
});

// ---------------------------------------------------------------- retry
const deadlock = () => Object.assign(new Error('deadlock detected'), { parent: { code: '40P01' } });

test('isRetryable: only deadlocks and serialization failures', () => {
  assert.equal(isRetryable(deadlock()), true);
  assert.equal(isRetryable({ parent: { code: '40001' } }), true);
  assert.equal(isRetryable({ parent: { code: '23505' } }), false);
  assert.equal(isRetryable(new Error('boom')), false);
  assert.equal(isRetryable(null), false);
});

test('withRetry: succeeds after two deadlocks (3rd attempt)', async () => {
  const seen = [];
  const result = await withRetry(async (attempt) => {
    seen.push(attempt);
    if (attempt < 3) throw deadlock();
    return 'ok';
  }, { baseDelayMs: 1 });
  assert.equal(result, 'ok');
  assert.deepEqual(seen, [1, 2, 3]);
});

test('withRetry: gives up after 3 attempts and rethrows the deadlock', async () => {
  let calls = 0;
  await assert.rejects(
    withRetry(async () => { calls += 1; throw deadlock(); }, { baseDelayMs: 1 }),
    (err) => err.parent.code === '40P01',
  );
  assert.equal(calls, 3);
});

test('withRetry: any other error is thrown at once, with no retry', async () => {
  let calls = 0;
  await assert.rejects(withRetry(async () => { calls += 1; throw new Error('not retryable'); }, { baseDelayMs: 1 }), /not retryable/);
  assert.equal(calls, 1);
});