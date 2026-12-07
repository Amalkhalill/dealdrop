'use strict';

// THE one place that decides "may this user do this?".
// Controllers never check roles themselves; they call assertCan(user, action, resource).
//
// Every decision follows the same order, so answers are consistent:
//   1. ROLE      - may this role do this kind of thing at all?        -> else 403 FORBIDDEN
//   2. VISIBLE   - can this user even see the resource?               -> else 404 NOT_FOUND
//   3. OWNERSHIP - they can see it, but is it theirs to change?       -> else 403 FORBIDDEN
//   4. STATE     - is the resource in a state that allows this?       -> else 409 INVALID_STATE
//
// Why 404 for "not visible": answering 403 would confirm that another customer's
// reservation (or someone's Draft deal) exists.
//
// Deal state *transitions* (schedule, unschedule, end) are validated by the domain
// state machine (Batch 4). The policy only checks role and ownership for them.

const AppError = require('../errors/AppError');
const { ROLES, DEAL_STATUS, RESERVATION_STATUS } = require('../domain/constants');

const allow = () => ({ allowed: true });
const deny403 = (message = 'You do not have permission to do this') =>
  ({ allowed: false, status: 403, code: 'FORBIDDEN', message });
const deny404 = (what) => ({ allowed: false, status: 404, code: 'NOT_FOUND', message: `${what} not found` });
const denyState = (message) => ({ allowed: false, status: 409, code: 'INVALID_STATE', message });

const isAdmin = (user) => user.role === ROLES.ADMIN;
const isManager = (user) => user.role === ROLES.DEAL_MANAGER;
const isCustomer = (user) => user.role === ROLES.CUSTOMER;
const isStaff = (user) => isAdmin(user) || isManager(user);

// ---- helpers on deals --------------------------------------------------------
// resource: { id, created_by, status }
function canViewDeal(user, deal) {
  if (deal.status !== DEAL_STATUS.DRAFT) return true; // everyone logged in sees non-draft deals
  return isAdmin(user) || (isManager(user) && deal.created_by === user.id); // drafts: staff only
}

function manageDeal(user, deal, { mustBeEditable = false } = {}) {
  if (!isStaff(user)) return deny403('Only staff can manage deals');
  if (!canViewDeal(user, deal)) return deny404('Deal');
  if (isManager(user) && deal.created_by !== user.id) return deny403('Deal managers can only manage their own deals');
  if (mustBeEditable && ![DEAL_STATUS.DRAFT, DEAL_STATUS.SCHEDULED].includes(deal.status)) {
    return denyState('A deal cannot be edited once it is live');
  }
  return allow();
}

// ---- helpers on reservations -------------------------------------------------
// resource: { id, user_id, status, deal_created_by }
function viewReservation(user, reservation) {
  if (isCustomer(user)) return reservation.user_id === user.id ? allow() : deny404('Reservation');
  if (isAdmin(user)) return allow();
  if (isManager(user)) return reservation.deal_created_by === user.id ? allow() : deny404('Reservation');
  return deny403();
}

// Cancel and pay: customers only, their own reservation only, and only while it is an ACTIVE_HOLD.
// (The transaction re-checks the status and the clock after locking the row; this is the early check.)
function actOnOwnHold(user, reservation, verb) {
  if (!isCustomer(user)) return deny403(`Only customers can ${verb} a reservation`);
  if (reservation.user_id !== user.id) return deny404('Reservation');
  if (reservation.status !== RESERVATION_STATUS.ACTIVE_HOLD) {
    return denyState(`Only an active hold can be ${verb === 'pay for' ? 'paid' : 'cancelled'}`);
  }
  return allow();
}

// Accept or decline a waitlist offer: customers only, their own offer only (someone else's looks
// non-existent), and only while it is still OFFERED.
function respondToOffer(user, reservation) {
  if (!isCustomer(user)) return deny403('Only customers can respond to a waitlist offer');
  if (reservation.user_id !== user.id) return deny404('Reservation');
  if (reservation.status === RESERVATION_STATUS.OFFERED) return allow();
  if (reservation.status === RESERVATION_STATUS.EXPIRED) {
    return { allowed: false, status: 409, code: 'OFFER_EXPIRED', message: 'This offer has expired' };
  }
  return denyState('This reservation is not an open waitlist offer');
}

// Join / leave the waitlist: customers only, and they must be able to see the deal (a Draft does not exist for them).
function joinOrLeaveWaitlist(user, deal, verb) {
  if (!isCustomer(user)) return deny403(`Only customers can ${verb} a waitlist`);
  if (!canViewDeal(user, deal)) return deny404('Deal');
  return allow();
}

// ---- the rule table ----------------------------------------------------------
const rules = {
  // users
  'users:manage': (user) => (isAdmin(user) ? allow() : deny403('Only admins can manage users')),

  // deals
  'deals:list': () => allow(),
  'deals:view': (user, deal) => (canViewDeal(user, deal) ? allow() : deny404('Deal')),
  'deals:create': (user) => (isStaff(user) ? allow() : deny403('Only staff can create deals')),
  'deals:edit': (user, deal) => manageDeal(user, deal, { mustBeEditable: true }),
  'deals:schedule': (user, deal) => manageDeal(user, deal),
  'deals:unschedule': (user, deal) => manageDeal(user, deal),
  'deals:end': (user, deal) => manageDeal(user, deal),
  'deals:ledger': (user, deal) => manageDeal(user, deal),
  'deals:analytics': (user, deal) => manageDeal(user, deal),

  // reports (the query itself is scoped to the manager's own deals)
  'reports:view': (user) => (isStaff(user) ? allow() : deny403('Only staff can view reports')),

  // reservations
  'reservations:create': (user, deal) => {
    if (!isCustomer(user)) return deny403('Only customers can reserve');
    if (!canViewDeal(user, deal)) return deny404('Deal');
    return allow();
  },
  'reservations:list': () => allow(), // each role sees a different slice; the query scopes it
  'reservations:view': viewReservation,
  'reservations:cancel': (user, reservation) => actOnOwnHold(user, reservation, 'cancel'),
  'reservations:pay': (user, reservation) => actOnOwnHold(user, reservation, 'pay for'),

  // accept / decline a waitlist offer (resource: the reservation)
  'offers:respond': respondToOffer,

  // waitlist (resource: the deal)
  'waitlist:join': (user, deal) => joinOrLeaveWaitlist(user, deal, 'join'),
  'waitlist:leave': (user, deal) => joinOrLeaveWaitlist(user, deal, 'leave'),
  // Customers see only their own entry (the service scopes it). Staff see the whole queue:
  // Admin on any deal, Deal Manager on their own deals only (same rule as the deal ledger).
  'waitlist:view': (user, deal) => {
    if (isCustomer(user)) return canViewDeal(user, deal) ? allow() : deny404('Deal');
    return manageDeal(user, deal);
  },
};

function can(user, action, resource) {
  const rule = rules[action];
  if (!rule) throw new Error(`Unknown policy action: ${action}`);
  return rule(user, resource);
}

// Throws an AppError (403 / 404 / 409) when the decision is "no".
function assertCan(user, action, resource) {
  const decision = can(user, action, resource);
  if (!decision.allowed) throw new AppError(decision.status, decision.code, decision.message);
}

// Express middleware for actions that need no resource (e.g. 'users:manage').
function authorize(action) {
  return (req, res, next) => {
    assertCan(req.user, action);
    next();
  };
}

module.exports = { can, assertCan, authorize, actions: Object.keys(rules) };
