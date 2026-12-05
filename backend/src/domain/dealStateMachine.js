'use strict';

// The deal lifecycle, in ONE place. No database, no HTTP: only rules.
//
//   DRAFT --schedule--> SCHEDULED --worker at go_live_at--> LIVE --stock hits 0--> SOLD_OUT
//     ^---unschedule----'                                    |  <--stock released (not ended)--'
//                                     LIVE or SOLD_OUT --ends_at (worker) or staff "end"--> ENDED (final)
//
// Who causes each move:
//   DRAFT -> SCHEDULED       staff (POST /deals/:id/schedule)
//   SCHEDULED -> DRAFT       staff (POST /deals/:id/unschedule)
//   SCHEDULED -> LIVE        worker, at go_live_at
//   LIVE -> SOLD_OUT         the reservation transaction, when available stock reaches 0   (Batch 5)
//   SOLD_OUT -> LIVE         a release (cancel / expiry), same transaction, if not ended   (Batch 5)
//   LIVE/SOLD_OUT -> ENDED   worker at ends_at, or staff "end"
//
// Any other move is rejected. Note that SOLD_OUT -> LIVE is NOT an edit: stock of a deal can
// never be edited once it is live. It only happens as the result of a release.

const AppError = require('../errors/AppError');
const { DEAL_STATUS: S } = require('./constants');

const TRANSITIONS = Object.freeze({
  [S.DRAFT]: [S.SCHEDULED],
  [S.SCHEDULED]: [S.DRAFT, S.LIVE],
  [S.LIVE]: [S.SOLD_OUT, S.ENDED],
  [S.SOLD_OUT]: [S.LIVE, S.ENDED],
  [S.ENDED]: [],
});

// A deal can be edited only before it goes live. After that nobody can change it.
const EDITABLE_STATUSES = Object.freeze([S.DRAFT, S.SCHEDULED]);

function canTransition(from, to) {
  return (TRANSITIONS[from] || []).includes(to);
}

function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new AppError(409, 'INVALID_STATE', `A deal cannot move from ${from} to ${to}`);
  }
}

function isEditable(status) {
  return EDITABLE_STATUSES.includes(status);
}

module.exports = { TRANSITIONS, EDITABLE_STATUSES, canTransition, assertTransition, isEditable };