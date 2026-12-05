'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE payments (
        id             SERIAL PRIMARY KEY,
        reservation_id INTEGER       NOT NULL REFERENCES reservations (id),
        charge_key     VARCHAR(200)  NOT NULL,
        amount         NUMERIC(10,2) NOT NULL,
        card_last4     CHAR(4)       NOT NULL,  -- only 4 characters fit: a full card number can never be stored
        status         VARCHAR(12)   NOT NULL DEFAULT 'PENDING',
        failure_reason TEXT,
        poll_attempts  INTEGER       NOT NULL DEFAULT 0,
        created_at     TIMESTAMPTZ   NOT NULL DEFAULT now(),
        resolved_at    TIMESTAMPTZ,
        CONSTRAINT payments_charge_key_unique UNIQUE (charge_key),
        CONSTRAINT payments_status_valid CHECK (status IN ('PENDING', 'APPROVED', 'DECLINED', 'ABANDONED', 'REFUNDED')),
        CONSTRAINT payments_amount_positive CHECK (amount > 0),
        CONSTRAINT payments_card_last4_format CHECK (card_last4 ~ '^[0-9]{4}$'),
        CONSTRAINT payments_poll_attempts_non_negative CHECK (poll_attempts >= 0)
      );
      CREATE INDEX payments_reservation_id_idx ON payments (reservation_id);
      CREATE INDEX payments_status_created_idx ON payments (status, created_at);

      -- A reservation can have at most ONE payment in flight at a time.
      CREATE UNIQUE INDEX payments_one_pending_per_reservation
        ON payments (reservation_id) WHERE status = 'PENDING';
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS payments;');
  },
};