'use strict';

// The waitlist rules that need no database (pure functions, easy to unit-test).
//
// Why a waitlist exists: when a deal is SOLD_OUT every unit is held or sold. Customers who missed
// out can queue (first come, first served). One entry = ONE unit.

const { DEAL_STATUS } = require('./constants');

// May a customer join the waitlist of a deal in this state?
//   deal: { status, not_over }   not_over = "ends_at is still in the future" (from the database clock)
// Returns { ok: true } or { ok: false, status, code, message }.
function decideJoin(deal) {
  if (deal.status === DEAL_STATUS.SOLD_OUT && deal.not_over) return { ok: true };
  if (deal.status === DEAL_STATUS.LIVE && deal.not_over) {
    return {
      ok: false, status: 409, code: 'STOCK_AVAILABLE',
      message: 'This deal still has units available. Reserve instead of joining the waitlist',
    };
  }
  return { ok: false, status: 409, code: 'DEAL_NOT_LIVE', message: 'This deal is not live right now' };
}

// A customer may hold at most `limit` units of a deal (holds + purchases + offers). Joining the
// waitlist means asking for one more unit, so it is refused when that would exceed the limit.
function decideLimit({ used, limit }) {
  if (used + 1 <= limit) return { ok: true };
  return {
    ok: false, status: 409, code: 'LIMIT_REACHED',
    message: `You already hold the maximum of ${limit} unit(s) of this deal, so you cannot join its waitlist`,
    details: [{ limit, already_reserved: used, requested: 1 }],
  };
}

module.exports = { decideJoin, decideLimit };
