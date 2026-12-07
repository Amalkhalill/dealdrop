'use strict';

// Pure unit test: no database, no HTTP. It checks the whole permission matrix of the
// policy layer (wrong role / wrong owner / wrong state) with plain objects.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const AppError = require('../src/errors/AppError');
const { can, assertCan, actions } = require('../src/policies');

const admin = { id: 1, role: 'admin' };
const manager = { id: 2, role: 'deal_manager' };
const otherManager = { id: 3, role: 'deal_manager' };
const customer = { id: 10, role: 'customer' };
const otherCustomer = { id: 11, role: 'customer' };

const deal = (status, created_by = manager.id) => ({ id: 1, status, created_by });
const reservation = (status, user_id = customer.id, deal_created_by = manager.id) => ({ id: 1, status, user_id, deal_created_by });

const expectAllowed = (user, action, resource) => assert.equal(can(user, action, resource).allowed, true, `${user.role} should be allowed to ${action}`);
function expectDenied(user, action, resource, status, code) {
  const decision = can(user, action, resource);
  assert.equal(decision.allowed, false, `${user.role} should NOT be allowed to ${action}`);
  assert.equal(decision.status, status);
  assert.equal(decision.code, code);
}

test('users:manage - admin only (wrong role -> 403)', () => {
  expectAllowed(admin, 'users:manage');
  expectDenied(manager, 'users:manage', undefined, 403, 'FORBIDDEN');
  expectDenied(customer, 'users:manage', undefined, 403, 'FORBIDDEN');
});

test('deals:create - staff only', () => {
  expectAllowed(admin, 'deals:create');
  expectAllowed(manager, 'deals:create');
  expectDenied(customer, 'deals:create', undefined, 403, 'FORBIDDEN');
});

test('deals:view - drafts are visible to staff owners only (others get 404)', () => {
  expectAllowed(admin, 'deals:view', deal('DRAFT'));
  expectAllowed(manager, 'deals:view', deal('DRAFT'));
  expectDenied(otherManager, 'deals:view', deal('DRAFT'), 404, 'NOT_FOUND');
  expectDenied(customer, 'deals:view', deal('DRAFT'), 404, 'NOT_FOUND');
  for (const status of ['SCHEDULED', 'LIVE', 'SOLD_OUT', 'ENDED']) {
    expectAllowed(customer, 'deals:view', deal(status));
    expectAllowed(otherManager, 'deals:view', deal(status));
  }
});

test('deals:edit - admin any, manager own only, never once live (wrong state -> 409, even for admin)', () => {
  expectAllowed(admin, 'deals:edit', deal('DRAFT'));
  expectAllowed(admin, 'deals:edit', deal('SCHEDULED'));
  expectAllowed(manager, 'deals:edit', deal('DRAFT'));
  expectAllowed(manager, 'deals:edit', deal('SCHEDULED'));

  for (const status of ['LIVE', 'SOLD_OUT', 'ENDED']) {
    expectDenied(admin, 'deals:edit', deal(status), 409, 'INVALID_STATE');
    expectDenied(manager, 'deals:edit', deal(status), 409, 'INVALID_STATE');
  }

  // wrong owner: can see the deal (403) vs cannot see it (404)
  expectDenied(otherManager, 'deals:edit', deal('SCHEDULED'), 403, 'FORBIDDEN');
  expectDenied(otherManager, 'deals:edit', deal('DRAFT'), 404, 'NOT_FOUND');

  // wrong role
  expectDenied(customer, 'deals:edit', deal('SCHEDULED'), 403, 'FORBIDDEN');
});

test('deals:schedule / unschedule / end - role and ownership only (state is the state machine\'s job)', () => {
  for (const action of ['deals:schedule', 'deals:unschedule', 'deals:end']) {
    expectAllowed(admin, action, deal('LIVE'));
    expectAllowed(manager, action, deal('LIVE'));
    expectDenied(otherManager, action, deal('LIVE'), 403, 'FORBIDDEN');
    expectDenied(otherManager, action, deal('DRAFT'), 404, 'NOT_FOUND');
    expectDenied(customer, action, deal('LIVE'), 403, 'FORBIDDEN');
  }
});

test('deals:ledger and deals:analytics - admin all, manager own deals, customers never', () => {
  for (const action of ['deals:ledger', 'deals:analytics']) {
    expectAllowed(admin, action, deal('LIVE'));
    expectAllowed(manager, action, deal('LIVE'));
    expectDenied(otherManager, action, deal('LIVE'), 403, 'FORBIDDEN');
    expectDenied(customer, action, deal('LIVE'), 403, 'FORBIDDEN');
  }
});

test('reports:view - staff only', () => {
  expectAllowed(admin, 'reports:view');
  expectAllowed(manager, 'reports:view');
  expectDenied(customer, 'reports:view', undefined, 403, 'FORBIDDEN');
});

test('reservations:create - customers only; staff get 403; draft deals are invisible (404)', () => {
  expectAllowed(customer, 'reservations:create', deal('LIVE'));
  expectDenied(admin, 'reservations:create', deal('LIVE'), 403, 'FORBIDDEN');
  expectDenied(manager, 'reservations:create', deal('LIVE'), 403, 'FORBIDDEN');
  expectDenied(customer, 'reservations:create', deal('DRAFT'), 404, 'NOT_FOUND');
});

test('reservations:view - customer own, admin all, manager own deals; wrong owner -> 404', () => {
  expectAllowed(customer, 'reservations:view', reservation('ACTIVE_HOLD'));
  expectDenied(otherCustomer, 'reservations:view', reservation('ACTIVE_HOLD'), 404, 'NOT_FOUND');
  expectAllowed(admin, 'reservations:view', reservation('CONFIRMED'));
  expectAllowed(manager, 'reservations:view', reservation('CONFIRMED'));
  expectDenied(otherManager, 'reservations:view', reservation('CONFIRMED'), 404, 'NOT_FOUND');
});

test('reservations:cancel and reservations:pay - own ACTIVE_HOLD only', () => {
  for (const action of ['reservations:cancel', 'reservations:pay']) {
    expectAllowed(customer, action, reservation('ACTIVE_HOLD'));

    // wrong owner: another customer's reservation must look like it does not exist
    expectDenied(otherCustomer, action, reservation('ACTIVE_HOLD'), 404, 'NOT_FOUND');

    // wrong role: staff may never reserve, pay or cancel
    expectDenied(admin, action, reservation('ACTIVE_HOLD'), 403, 'FORBIDDEN');
    expectDenied(manager, action, reservation('ACTIVE_HOLD'), 403, 'FORBIDDEN');

    // wrong state
    for (const status of ['PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'OFFERED']) {
      expectDenied(customer, action, reservation(status), 409, 'INVALID_STATE');
    }
  }
});

test('waitlist:join and waitlist:leave - customers only; drafts do not exist for them', () => {
  for (const action of ['waitlist:join', 'waitlist:leave']) {
    expectAllowed(customer, action, deal('SOLD_OUT'));
    expectDenied(admin, action, deal('SOLD_OUT'), 403, 'FORBIDDEN'); // wrong role
    expectDenied(manager, action, deal('SOLD_OUT'), 403, 'FORBIDDEN');
    expectDenied(customer, action, deal('DRAFT'), 404, 'NOT_FOUND'); // not visible
  }
});

test('waitlist:view - customer any visible deal, admin any deal, manager own deals only (others 403)', () => {
  expectAllowed(customer, 'waitlist:view', deal('SOLD_OUT'));
  expectDenied(customer, 'waitlist:view', deal('DRAFT'), 404, 'NOT_FOUND');
  expectAllowed(admin, 'waitlist:view', deal('SOLD_OUT'));
  expectAllowed(manager, 'waitlist:view', deal('SOLD_OUT'));
  expectDenied(otherManager, 'waitlist:view', deal('SOLD_OUT'), 403, 'FORBIDDEN');
  expectDenied(otherManager, 'waitlist:view', deal('DRAFT'), 404, 'NOT_FOUND');
});

test('offers:respond - customers only, own offer only, and only while it is OFFERED', () => {
  expectAllowed(customer, 'offers:respond', reservation('OFFERED'));
  expectDenied(otherCustomer, 'offers:respond', reservation('OFFERED'), 404, 'NOT_FOUND'); // wrong owner: looks non-existent
  expectDenied(admin, 'offers:respond', reservation('OFFERED'), 403, 'FORBIDDEN'); // wrong role
  expectDenied(manager, 'offers:respond', reservation('OFFERED'), 403, 'FORBIDDEN');
  expectDenied(customer, 'offers:respond', reservation('EXPIRED'), 409, 'OFFER_EXPIRED'); // the window has run out
  for (const status of ['ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED']) {
    expectDenied(customer, 'offers:respond', reservation(status), 409, 'INVALID_STATE'); // wrong state
  }
});

test('list actions are open to every logged-in role (the query scopes the rows)', () => {
  for (const user of [admin, manager, customer]) {
    expectAllowed(user, 'deals:list');
    expectAllowed(user, 'reservations:list');
  }
});

test('assertCan throws an AppError carrying the decision; unknown actions are a programming error', () => {
  assert.doesNotThrow(() => assertCan(admin, 'users:manage'));
  assert.throws(
    () => assertCan(customer, 'users:manage'),
    (err) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN',
  );
  assert.throws(() => can(admin, 'nuke:everything'), /Unknown policy action/);
});

test('every action in the rule table is covered by this file', () => {
  const covered = [
    'users:manage', 'deals:list', 'deals:view', 'deals:create', 'deals:edit', 'deals:schedule', 'deals:unschedule',
    'deals:end', 'deals:ledger', 'deals:analytics', 'reports:view', 'reservations:create', 'reservations:list',
    'reservations:view', 'reservations:cancel', 'reservations:pay', 'waitlist:join', 'waitlist:leave', 'waitlist:view', 'offers:respond',
  ];
  assert.deepEqual([...actions].sort(), [...covered].sort());
});
