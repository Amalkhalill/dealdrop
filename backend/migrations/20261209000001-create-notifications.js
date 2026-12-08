'use strict';

// Batch 15 (SHOULD: waitlist notifications, in-app only).
//
// One row = one message for one customer ("A unit is reserved for you", "Your offer expired", ...).
// Rows are written INSIDE the same database transaction that changes the waitlist, so a customer is
// told about an offer if and only if the offer really exists (no lost and no phantom messages).
// The browser only reads them (and marks them as read); it never creates them.

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE notifications (
        id             SERIAL PRIMARY KEY,
        user_id        INTEGER      NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        kind           VARCHAR(30)  NOT NULL,
        deal_id        INTEGER      REFERENCES deals (id) ON DELETE CASCADE,
        reservation_id INTEGER      REFERENCES reservations (id) ON DELETE SET NULL,
        title          VARCHAR(120) NOT NULL,
        body           TEXT         NOT NULL,
        created_at     TIMESTAMPTZ  NOT NULL DEFAULT clock_timestamp(),
        read_at        TIMESTAMPTZ,

        CONSTRAINT notifications_kind_valid CHECK (kind IN ('OFFER_RECEIVED', 'OFFER_EXPIRED', 'WAITLIST_CLOSED'))
      );

      -- "my newest notifications" and "how many are unread?"
      CREATE INDEX notifications_user_idx ON notifications (user_id, id DESC);
      CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS notifications;');
  },
};
