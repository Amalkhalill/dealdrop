'use strict';

// The wording of every notification, in one place (pure functions: easy to test).
// "{deal}" is replaced by the deal title inside the SQL INSERT, so the title is always the current one.

const KIND = Object.freeze({
  OFFER_RECEIVED: 'OFFER_RECEIVED',
  OFFER_EXPIRED: 'OFFER_EXPIRED',
  WAITLIST_CLOSED: 'WAITLIST_CLOSED',
});

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function describe(kind, { offerMinutes } = {}) {
  switch (kind) {
    case KIND.OFFER_RECEIVED:
      return {
        title: 'A unit is reserved for you',
        body: `Good news: a unit of "{deal}" is being held just for you. Accept it within ${plural(offerMinutes, 'minute')}, or it moves to the next customer in line.`,
      };
    case KIND.OFFER_EXPIRED:
      return {
        title: 'Your waitlist offer expired',
        body: 'You did not accept the unit of "{deal}" in time, so it went to the next customer and you left the waitlist. You can join again; you will be placed at the end.',
      };
    case KIND.WAITLIST_CLOSED:
      return {
        title: 'You left the waitlist',
        body: 'The waitlist for "{deal}" closed for you (the deal ended, or you already reached the per-customer limit).',
      };
    default:
      throw new Error(`Unknown notification kind: ${kind}`);
  }
}

module.exports = { KIND, describe };
