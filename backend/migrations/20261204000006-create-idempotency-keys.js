'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE idempotency_keys (
        id              SERIAL PRIMARY KEY,
        user_id         INTEGER      NOT NULL REFERENCES users (id),
        endpoint        VARCHAR(100) NOT NULL,
        "key"           VARCHAR(200) NOT NULL,
        request_hash    CHAR(64)     NOT NULL,
        status          VARCHAR(12)  NOT NULL DEFAULT 'PROCESSING',
        response_status INTEGER,
        response_body   JSONB,
        created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
        -- The heart of idempotency: the same user cannot reuse a key on the same endpoint.
        CONSTRAINT idempotency_keys_unique UNIQUE (user_id, endpoint, "key"),
        CONSTRAINT idempotency_status_valid CHECK (status IN ('PROCESSING', 'COMPLETED')),
        CONSTRAINT idempotency_completed_has_response CHECK (
          status <> 'COMPLETED' OR (response_status IS NOT NULL AND response_body IS NOT NULL)
        )
      );
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS idempotency_keys;');
  },
};