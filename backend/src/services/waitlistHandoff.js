'use strict';

// The heart of the waitlist: what happens to units that were just released.
//
// It runs INSIDE the release transaction (cancel, expiry, declined-after-expiry, abandoned payment,
// declined / missed offer all end in releaseHold), after the deal row has been locked
// (see sql/waitlist.sql.js, lockDealForUpdate). For every released unit:
//
//   * somebody is waiting  -> the unit is NOT given back to the public. It becomes an OFFERED
//     reservation (one unit) for the first customer in line. The deal's counters do not change
//     (the unit was held before and is held after), so the deal stays SOLD_OUT and nobody else
//     can reserve it.
//   * nobody is waiting    -> the caller gives the unit back to public stock (deal becomes LIVE).
//
// Returns how many units were handed over to waiting customers.

const logger = require('../config/logger');
const env = require('../config/env');
const { RESERVATION_STATUS: R, LEDGER_TYPE, ACTOR_TYPE, DEAL_STATUS } = require('../domain/constants');
const stock = require('../../sql/stock.sql');
const waitlist = require('../../sql/waitlist.sql');
const notifications = require('../../sql/notifications.sql');
const { KIND } = require('../domain/notificationMessages');

// deal: the row returned by waitlist.lockDealForUpdate (already locked by this transaction).
async function handOverReleasedUnits(transaction, deal, quantity) {
  // Only a SOLD_OUT deal that has not ended has a queue to serve. (A LIVE deal has public stock, so
  // by design nobody waits there; an ended deal offers nothing any more.)
  if (deal.status !== DEAL_STATUS.SOLD_OUT || !deal.not_over) return 0;

  let handedOver = 0;
  while (handedOver < quantity) {
    const waiter = await waitlist.lockNextWaiter(transaction, deal.id); // eslint-disable-line no-await-in-loop
    if (!waiter) break;

    // The limit counts holds + purchases + offers. If the customer reached it while waiting, they
    // cannot take another unit: close their entry and try the next person.
    const used = await stock.sumActiveQuantity(transaction, deal.id, waiter.user_id); // eslint-disable-line no-await-in-loop
    if (used + 1 > deal.per_customer_limit) {
      await waitlist.closeEntry(transaction, waiter.id, 'limit_reached'); // eslint-disable-line no-await-in-loop
      await notifications.notify(transaction, { userId: waiter.user_id, kind: KIND.WAITLIST_CLOSED, dealId: deal.id }); // eslint-disable-line no-await-in-loop
      logger.info({ dealId: deal.id, entryId: waiter.id, userId: waiter.user_id }, 'waitlist entry closed: limit reached');
      continue; // eslint-disable-line no-continue
    }

    const offer = await waitlist.insertOffer(transaction, deal.id, waiter.user_id, env.waitlistOfferMinutes); // eslint-disable-line no-await-in-loop
    await stock.insertEvent(transaction, { reservationId: offer.id, from: null, to: R.OFFERED, reason: 'Unit offered from the waitlist' }); // eslint-disable-line no-await-in-loop
    if (!await waitlist.markOffered(transaction, waiter.id, offer.id)) { // eslint-disable-line no-await-in-loop
      throw new Error(`Waitlist entry ${waiter.id} changed while it was being offered`);
    }
    // Ledger: the release entry of the old reservation gave the unit back (+1 available, -1 held);
    // this entry takes it again for the waiting customer (-1 available, +1 held). Together they add up to zero.
    await stock.insertLedger(transaction, { // eslint-disable-line no-await-in-loop
      dealId: deal.id,
      reservationId: offer.id,
      entryType: LEDGER_TYPE.RESERVE,
      deltaAvailable: -1,
      deltaHeld: 1,
      deltaSold: 0,
      actorId: null,
      actorType: ACTOR_TYPE.SYSTEM,
      reason: 'Released unit offered to the next customer on the waitlist',
    });
    // The customer is told in the SAME transaction: the message exists if and only if the offer exists.
    await notifications.notify(transaction, { // eslint-disable-line no-await-in-loop
      userId: waiter.user_id, kind: KIND.OFFER_RECEIVED, dealId: deal.id, reservationId: offer.id, offerMinutes: env.waitlistOfferMinutes,
    });
    logger.info({ dealId: deal.id, entryId: waiter.id, userId: waiter.user_id, offerId: offer.id }, 'waitlist offer created');
    handedOver += 1;
  }
  return handedOver;
}

module.exports = { handOverReleasedUnits };
