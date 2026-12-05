'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE users (
        id            SERIAL PRIMARY KEY,
        name          VARCHAR(120) NOT NULL,
        email         VARCHAR(255) NOT NULL,
        password_hash VARCHAR(100) NOT NULL,
        role          VARCHAR(20)  NOT NULL,
        is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
        created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
        updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
        CONSTRAINT users_email_unique    UNIQUE (email),
        CONSTRAINT users_email_lowercase CHECK (email = lower(email)),
        CONSTRAINT users_role_valid      CHECK (role IN ('admin', 'deal_manager', 'customer'))
      );

      CREATE TABLE sessions (
        id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id    INTEGER     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        expires_at TIMESTAMPTZ NOT NULL,
        revoked_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX sessions_user_id_idx ON sessions (user_id);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS sessions; DROP TABLE IF EXISTS users;');
  },
};