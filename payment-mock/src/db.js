'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// The mock's OWN store. The idempotency key is the PRIMARY KEY, so the database
// itself makes it impossible to create two charges for the same key.
// Only the last 4 digits of a card are ever stored.
function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS charges (
      idempotency_key TEXT PRIMARY KEY,
      reservation_id  TEXT NOT NULL,
      amount          NUMERIC NOT NULL,
      card_last4      TEXT NOT NULL,
      status          TEXT NOT NULL CHECK (status IN ('pending','approved','declined','rejected','refunded')),
      failure_reason  TEXT,
      created_at      TEXT NOT NULL,
      completes_at    TEXT,
      refunded_at     TEXT
    );
  `);
  return db;
}

module.exports = { openDb };