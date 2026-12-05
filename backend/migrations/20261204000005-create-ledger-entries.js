'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE ledger_entries (
        id              SERIAL PRIMARY KEY,
        deal_id         INTEGER     NOT NULL REFERENCES deals (id),
        reservation_id  INTEGER     REFERENCES reservations (id),
        entry_type      VARCHAR(10) NOT NULL,
        delta_available INTEGER     NOT NULL,
        delta_held      INTEGER     NOT NULL,
        delta_sold      INTEGER     NOT NULL,
        actor_id        INTEGER     REFERENCES users (id),
        actor_type      VARCHAR(10) NOT NULL,
        reason          TEXT        NOT NULL,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT ledger_entry_type_valid CHECK (entry_type IN ('reserve', 'release', 'expire', 'confirm')),
        CONSTRAINT ledger_actor_type_valid CHECK (actor_type IN ('user', 'system')),
        -- "user" entries must name the user, "system" entries must not.
        CONSTRAINT ledger_actor_consistent CHECK (
          (actor_type = 'user' AND actor_id IS NOT NULL) OR (actor_type = 'system' AND actor_id IS NULL)
        ),
        -- Total stock never changes in a reservation movement, so the three deltas cancel out.
        CONSTRAINT ledger_deltas_balance CHECK (delta_available + delta_held + delta_sold = 0),
        -- Each entry type has one allowed "shape".
        CONSTRAINT ledger_entry_shape_valid CHECK (
          (entry_type = 'reserve' AND delta_available < 0 AND delta_held > 0 AND delta_sold = 0) OR
          (entry_type = 'confirm' AND delta_available = 0 AND delta_held < 0 AND delta_sold > 0) OR
          (entry_type IN ('release', 'expire') AND delta_available > 0 AND delta_held < 0 AND delta_sold = 0)
        )
      );
      CREATE INDEX ledger_entries_deal_id_idx ON ledger_entries (deal_id);
      CREATE INDEX ledger_entries_reservation_id_idx ON ledger_entries (reservation_id);

      -- Append-only: nobody (not even the app) can change or delete a ledger row.
      CREATE FUNCTION ledger_entries_block_changes() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'ledger_entries is append-only: % is not allowed', TG_OP;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER ledger_entries_append_only
        BEFORE UPDATE OR DELETE ON ledger_entries
        FOR EACH ROW EXECUTE FUNCTION ledger_entries_block_changes();
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE IF EXISTS ledger_entries;
      DROP FUNCTION IF EXISTS ledger_entries_block_changes();
    `);
  },
};