'use strict';

// What does a card number do? Pure function: no database, no clock. (Unit-tested.)
//
//   4242 4242 4242 4242  approved
//   4000 0000 0000 0002  declined (insufficient funds)
//   4000 0000 0000 0119  no response for 15 seconds, then approved
//   anything else        rejected as an invalid card

const TEST_CARDS = Object.freeze({
  '4242424242424242': { kind: 'approved' },
  '4000000000000002': { kind: 'declined', failure_reason: 'insufficient_funds' },
  '4000000000000119': { kind: 'delayed_approval' },
});

const normalizeCard = (raw) => String(raw).replace(/[\s-]/g, '');
const last4 = (raw) => normalizeCard(raw).slice(-4);

// RANDOM mode: the card number is ignored and the outcome is drawn by chance. It only works when
// BOTH the mock switch is on and this request asked for it (the API adds that header only when
// ITS switch is on as well). Default: off.
function decideOutcome(cardNumber, options = {}) {
  const { randomMode = false, randomRequested = false, declineRate = 0, timeoutRate = 0, rng = Math.random } = options;
  if (randomMode && randomRequested) {
    const roll = rng();
    if (roll < timeoutRate) return { kind: 'delayed_approval' };
    if (roll < timeoutRate + declineRate) return { kind: 'declined', failure_reason: 'random_decline' };
    return { kind: 'approved' };
  }
  return TEST_CARDS[normalizeCard(cardNumber)] || { kind: 'rejected', failure_reason: 'invalid_card' };
}

module.exports = { TEST_CARDS, normalizeCard, last4, decideOutcome };
