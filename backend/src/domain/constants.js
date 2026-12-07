'use strict';

// Single source of truth for every status / role value.
// These strings are EXACTLY the ones in the design document and in the
// database CHECK constraints. Never type them by hand elsewhere.

const ROLES = Object.freeze({
  ADMIN: 'admin',
  DEAL_MANAGER: 'deal_manager',
  CUSTOMER: 'customer',
});

const DEAL_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  SCHEDULED: 'SCHEDULED',
  LIVE: 'LIVE',
  SOLD_OUT: 'SOLD_OUT',
  ENDED: 'ENDED',
});

const RESERVATION_STATUS = Object.freeze({
  ACTIVE_HOLD: 'ACTIVE_HOLD',
  PAYMENT_PENDING: 'PAYMENT_PENDING',
  CONFIRMED: 'CONFIRMED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED',
  // A released unit held for ONE waiting customer for a short exclusive window (Batch 14 creates them).
  OFFERED: 'OFFERED',
});

const PAYMENT_STATUS = Object.freeze({
  PENDING: 'PENDING',
  APPROVED: 'APPROVED',
  DECLINED: 'DECLINED',
  ABANDONED: 'ABANDONED',
  REFUNDED: 'REFUNDED',
});

// One row of the waitlist queue. WAITING and OFFERED are the two "active" states.
const WAITLIST_STATUS = Object.freeze({
  WAITING: 'WAITING',
  OFFERED: 'OFFERED',
  ACCEPTED: 'ACCEPTED',
  MISSED: 'MISSED',
  CANCELLED: 'CANCELLED',
  CLOSED: 'CLOSED',
});

const LEDGER_TYPE = Object.freeze({
  RESERVE: 'reserve',
  RELEASE: 'release',
  EXPIRE: 'expire',
  CONFIRM: 'confirm',
});

const ACTOR_TYPE = Object.freeze({ USER: 'user', SYSTEM: 'system' });

const IDEMPOTENCY_STATUS = Object.freeze({ PROCESSING: 'PROCESSING', COMPLETED: 'COMPLETED' });

module.exports = {
  ROLES,
  DEAL_STATUS,
  RESERVATION_STATUS,
  PAYMENT_STATUS,
  WAITLIST_STATUS,
  LEDGER_TYPE,
  ACTOR_TYPE,
  IDEMPOTENCY_STATUS,
};
