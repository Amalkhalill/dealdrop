'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE reservations (
        id         SERIAL PRIMARY KEY,
        deal_id    INTEGER     NOT NULL REFERENCES deals (id),
        user_id    INTEGER     NOT NULL REFERENCES users (id),
        quantity   INTEGER     NOT NULL,
        status     VARCHAR(20) NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT reservations_quantity_positive CHECK (quantity > 0),
        CONSTRAINT reservations_status_valid CHECK (
          status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')
        )
      );
      -- used by the expiry sweep
      CREATE INDEX reservations_status_expires_idx ON reservations (status, expires_at);
      -- used by the per-customer limit check
      CREATE INDEX reservations_deal_user_status_idx ON reservations (deal_id, user_id, status);
      -- used by "My reservations"
      CREATE INDEX reservations_user_id_idx ON reservations (user_id);

      CREATE TABLE reservation_events (
        id             SERIAL PRIMARY KEY,
        reservation_id INTEGER     NOT NULL REFERENCES reservations (id),
        from_status    VARCHAR(20),
        to_status      VARCHAR(20) NOT NULL,
        reason         TEXT,
        "at"           TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT reservation_events_from_valid CHECK (
          from_status IS NULL OR from_status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')
        ),
        CONSTRAINT reservation_events_to_valid CHECK (
          to_status IN ('ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED')
        )
      );
      CREATE INDEX reservation_events_reservation_id_idx ON reservation_events (reservation_id);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS reservation_events; DROP TABLE IF EXISTS reservations;');
  },
};