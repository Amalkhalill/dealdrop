'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE deals (
        id                 SERIAL PRIMARY KEY,
        created_by         INTEGER       NOT NULL REFERENCES users (id),
        title              VARCHAR(200)  NOT NULL,
        description        TEXT          NOT NULL DEFAULT '',
        image_url          TEXT,
        original_price     NUMERIC(10,2) NOT NULL,
        deal_price         NUMERIC(10,2) NOT NULL,
        starting_stock     INTEGER       NOT NULL,
        total_stock        INTEGER       NOT NULL,
        available_stock    INTEGER       NOT NULL,
        held_stock         INTEGER       NOT NULL DEFAULT 0,
        sold_stock         INTEGER       NOT NULL DEFAULT 0,
        go_live_at         TIMESTAMPTZ   NOT NULL,
        ends_at            TIMESTAMPTZ   NOT NULL,
        per_customer_limit INTEGER       NOT NULL DEFAULT 2,
        hold_minutes       INTEGER       NOT NULL DEFAULT 10,
        status             VARCHAR(12)   NOT NULL DEFAULT 'DRAFT',
        created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
        updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),

        -- The database refuses bad data even if our code has a bug.
        CONSTRAINT deals_status_valid CHECK (status IN ('DRAFT', 'SCHEDULED', 'LIVE', 'SOLD_OUT', 'ENDED')),
        CONSTRAINT deals_prices_positive CHECK (original_price > 0 AND deal_price > 0),
        CONSTRAINT deals_price_not_above_original CHECK (deal_price <= original_price),
        CONSTRAINT deals_stock_positive CHECK (starting_stock > 0 AND total_stock > 0),
        CONSTRAINT deals_stock_non_negative CHECK (
          available_stock >= 0 AND held_stock >= 0 AND sold_stock >= 0 AND total_stock >= 0 AND starting_stock >= 0
        ),
        CONSTRAINT deals_stock_invariant CHECK (available_stock + held_stock + sold_stock = total_stock),
        CONSTRAINT deals_time_order CHECK (go_live_at < ends_at),
        CONSTRAINT deals_limit_positive CHECK (per_customer_limit >= 1),
        CONSTRAINT deals_hold_positive CHECK (hold_minutes >= 1),
        -- Status and stock must agree (the design flips status in the same statement as stock).
        CONSTRAINT deals_sold_out_means_zero CHECK (status <> 'SOLD_OUT' OR available_stock = 0),
        CONSTRAINT deals_live_means_stock CHECK (status <> 'LIVE' OR available_stock > 0)
      );
      CREATE INDEX deals_created_by_idx ON deals (created_by);
      CREATE INDEX deals_status_go_live_idx ON deals (status, go_live_at);
      CREATE INDEX deals_status_ends_idx ON deals (status, ends_at);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS deals;');
  },
};