'use strict';

// Batch 13 (SHOULD: waitlist).
//
// 1. A reservation can now also be OFFERED: a unit that was released by someone else and is held
//    for ONE waiting customer for a short exclusive window. It is a real reservation, so the
//    stock counters keep adding up (an offered unit is simply a held unit).
//    -> the status CHECK constraints of `reservations` and `reservation_events` accept 'OFFERED'.
// 2. `waitlist_entries`: the first-come-first-served queue. One row = one customer waiting for
//    ONE unit of ONE sold-out deal. The queue order is the row id (ascending).
//
// Nothing here changes how stock is allocated or released.

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      -- ---- 1. allow the OFFERED reservation status -------------------------------------------
      ALTER TABLE reservations DROP CONSTRAINT reservations_status_valid;
      ALTER TABLE reservations ADD CONSTRAINT reservations_status_valid CHECK (
        status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'OFFERED')
      );

      ALTER TABLE reservation_events DROP CONSTRAINT reservation_events_from_valid;
      ALTER TABLE reservation_events ADD CONSTRAINT reservation_events_from_valid CHECK (
        from_status IS NULL OR from_status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'OFFERED')
      );
      ALTER TABLE reservation_events DROP CONSTRAINT reservation_events_to_valid;
      ALTER TABLE reservation_events ADD CONSTRAINT reservation_events_to_valid CHECK (
        to_status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'OFFERED')
      );

      -- ---- 2. the waitlist -------------------------------------------------------------------
      CREATE TABLE waitlist_entries (
        id                   SERIAL PRIMARY KEY,           -- queue position: lower id = earlier in line
        deal_id              INTEGER      NOT NULL REFERENCES deals (id),
        user_id              INTEGER      NOT NULL REFERENCES users (id),
        status               VARCHAR(12)  NOT NULL DEFAULT 'WAITING',
        offer_reservation_id INTEGER      REFERENCES reservations (id), -- the OFFERED reservation (Batch 14)
        close_reason         VARCHAR(30),                              -- only for CLOSED
        created_at           TIMESTAMPTZ  NOT NULL DEFAULT clock_timestamp(),
        offered_at           TIMESTAMPTZ,
        resolved_at          TIMESTAMPTZ,

        CONSTRAINT waitlist_status_valid CHECK (
          status IN ('WAITING', 'OFFERED', 'ACCEPTED', 'MISSED', 'CANCELLED', 'CLOSED')
        ),
        -- Each status has one allowed "shape" (same idea as the ledger shape check).
        CONSTRAINT waitlist_shape_valid CHECK (
          (status = 'WAITING'   AND offer_reservation_id IS NULL     AND offered_at IS NULL     AND resolved_at IS NULL) OR
          (status = 'OFFERED'   AND offer_reservation_id IS NOT NULL AND offered_at IS NOT NULL AND resolved_at IS NULL) OR
          (status IN ('ACCEPTED', 'MISSED') AND offer_reservation_id IS NOT NULL AND resolved_at IS NOT NULL) OR
          (status IN ('CANCELLED', 'CLOSED') AND resolved_at IS NOT NULL)
        ),
        -- (A CHECK passes when its result is NULL, so "IS NOT NULL" is spelled out on purpose.)
        CONSTRAINT waitlist_close_reason_valid CHECK (
          (status = 'CLOSED' AND close_reason IS NOT NULL AND close_reason IN ('deal_ended', 'limit_reached')) OR
          (status <> 'CLOSED' AND close_reason IS NULL)
        )
      );

      -- A customer can be in the queue of a deal only ONCE at a time (waiting or holding an offer).
      -- Because it is a unique index, even two requests at the same instant cannot both succeed.
      CREATE UNIQUE INDEX waitlist_one_active_per_user_deal
        ON waitlist_entries (deal_id, user_id) WHERE status IN ('WAITING', 'OFFERED');

      -- One offered reservation belongs to exactly one entry.
      CREATE UNIQUE INDEX waitlist_offer_reservation_unique
        ON waitlist_entries (offer_reservation_id) WHERE offer_reservation_id IS NOT NULL;

      -- "Who is next in line for this deal?" and "how many are waiting?"
      CREATE INDEX waitlist_queue_idx ON waitlist_entries (deal_id, id) WHERE status = 'WAITING';
      CREATE INDEX waitlist_user_idx ON waitlist_entries (user_id, id);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM reservations WHERE status = 'OFFERED')
           OR EXISTS (SELECT 1 FROM reservation_events WHERE from_status = 'OFFERED' OR to_status = 'OFFERED') THEN
          RAISE EXCEPTION 'Cannot undo: OFFERED reservations exist. Resolve or remove them first (their units are held).';
        END IF;
      END $$;

      DROP TABLE IF EXISTS waitlist_entries;

      ALTER TABLE reservation_events DROP CONSTRAINT reservation_events_to_valid;
      ALTER TABLE reservation_events ADD CONSTRAINT reservation_events_to_valid CHECK (
        to_status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')
      );
      ALTER TABLE reservation_events DROP CONSTRAINT reservation_events_from_valid;
      ALTER TABLE reservation_events ADD CONSTRAINT reservation_events_from_valid CHECK (
        from_status IS NULL OR from_status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')
      );
      ALTER TABLE reservations DROP CONSTRAINT reservations_status_valid;
      ALTER TABLE reservations ADD CONSTRAINT reservations_status_valid CHECK (
        status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')
      );
    `);
  },
};
