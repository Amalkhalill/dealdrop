'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { KIND, describe } = require('../src/domain/notificationMessages');

test('every notification kind has a title and a body that names the deal', () => {
  for (const kind of Object.values(KIND)) {
    const m = describe(kind, { offerMinutes: 5 });
    assert.ok(m.title.length > 0 && m.title.length <= 120);
    assert.ok(m.body.includes('{deal}'), `${kind} must mention the deal`);
  }
});

test('the offer message states the exact number of minutes (singular and plural)', () => {
  assert.match(describe(KIND.OFFER_RECEIVED, { offerMinutes: 5 }).body, /within 5 minutes/);
  assert.match(describe(KIND.OFFER_RECEIVED, { offerMinutes: 1 }).body, /within 1 minute,/);
});

test('an unknown kind is rejected', () => {
  assert.throws(() => describe('NOPE'), /Unknown notification kind/);
});
