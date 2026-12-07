'use strict';

// Columns the reconciliation job needs. They live in PostgreSQL (nothing business-critical is
// kept in memory), so any number of workers behave correctly:
//   next_check_at    when this payment may be looked at again (backoff, and a short "lease" while a
//                    worker is checking it, so two workers do not check the same payment at once)
//   check_failures   how many times in a row the payment provider could not be reached
//   last_checked_at  when a worker last looked
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE payments
        ADD COLUMN next_check_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        ADD COLUMN check_failures  INTEGER     NOT NULL DEFAULT 0,
        ADD COLUMN last_checked_at TIMESTAMPTZ;
      ALTER TABLE payments
        ADD CONSTRAINT payments_check_failures_non_negative CHECK (check_failures >= 0);
      -- "Open" = still needs the worker's attention (PENDING, or ABANDONED but not yet closed/refunded).
      CREATE INDEX payments_open_check_idx ON payments (next_check_at)
        WHERE status IN ('PENDING', 'ABANDONED') AND resolved_at IS NULL;
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX IF EXISTS payments_open_check_idx;
      ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_check_failures_non_negative;
      ALTER TABLE payments
        DROP COLUMN IF EXISTS last_checked_at,
        DROP COLUMN IF EXISTS check_failures,
        DROP COLUMN IF EXISTS next_check_at;
    `);
  },
};
