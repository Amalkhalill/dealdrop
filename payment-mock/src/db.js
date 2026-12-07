'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// The mock's OWN store. The idempotency key is the PRIMARY KEY, so the database itself makes
// it impossible to create two charges for the same key.
// Only the last 4 digits of a card are ever stored.
//
//   status       pending | approved | declined | rejected | cancelled | refunded
//   final_status only for the "silent" test card: what a pending charge turns into at completes_at
const SCHEMA_VERSION = 2;

const CREATE_CHARGES = `
  CREATE TABLE charges (
    idempotency_key TEXT PRIMARY KEY,
    reservation_id  TEXT NOT NULL,
    amount          NUMERIC NOT NULL,
    card_last4      TEXT NOT NULL,
    status          TEXT NOT NULL CHECK (status IN ('pending','approved','declined','rejected','cancelled','refunded')),
    final_status    TEXT CHECK (final_status IS NULL OR final_status IN ('approved','declined','rejected')),
    failure_reason  TEXT,
    created_at      TEXT NOT NULL,
    completes_at    TEXT,
    refunded_at     TEXT
  )`;

function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');

  const version = db.pragma('user_version', { simple: true });
  if (version < SCHEMA_VERSION) {
    // Version 1 (Batch 1) made an EMPTY table because no endpoint existed yet. Rebuild it with the
    // final columns. If it ever holds data we refuse to drop it instead of losing charges.
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'charges'").get();
    if (exists && db.prepare('SELECT count(*) AS n FROM charges').get().n > 0) {
      throw new Error('charges table has rows from an older schema; migrate it by hand before starting');
    }
    db.exec('BEGIN');
    db.exec('DROP TABLE IF EXISTS charges');
    db.exec(CREATE_CHARGES);
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  }
  return db;
}

module.exports = { openDb, SCHEMA_VERSION };
