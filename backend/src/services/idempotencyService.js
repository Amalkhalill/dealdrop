'use strict';

const { QueryTypes } = require('sequelize');
const { sequelize } = require('../db/sequelize');
const AppError = require('../errors/AppError');

const run = (sql, bind, transaction) => sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });

// Step 1 of every idempotent request, INSIDE the request's own transaction.
//
// INSERT ... ON CONFLICT DO NOTHING on the UNIQUE(user, endpoint, key) index:
//   * we are first            -> the row is ours, carry on
//   * someone else is still running the same key -> PostgreSQL makes us WAIT here until that
//     transaction commits or rolls back. Then:
//        - it committed   -> the row exists: we return the stored answer (or 409 if the request differs)
//        - it rolled back -> our insert succeeds and we simply proceed as the first
async function begin(transaction, { userId, endpoint, key, requestHash }) {
  const inserted = await run(
    `INSERT INTO idempotency_keys (user_id, endpoint, "key", request_hash)
     VALUES ($1::int, $2::text, $3::text, $4::text)
     ON CONFLICT (user_id, endpoint, "key") DO NOTHING
     RETURNING id`,
    [userId, endpoint, key, requestHash],
    transaction,
  );
  if (inserted.length > 0) return { id: inserted[0].id, replay: null };

  const [row] = await run(
    `SELECT id, request_hash, status, response_status, response_body
       FROM idempotency_keys
      WHERE user_id = $1::int AND endpoint = $2::text AND "key" = $3::text`,
    [userId, endpoint, key],
    transaction,
  );
  if (row.request_hash !== requestHash) {
    throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'This Idempotency-Key was already used for a different request');
  }
  if (row.status === 'COMPLETED') {
    return { id: row.id, replay: { status: row.response_status, body: row.response_body } };
  }
  throw new AppError(409, 'IDEMPOTENCY_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed');
}

// Last step, in the same transaction as the work itself: store the answer to replay later.
async function complete(transaction, id, status, body) {
  await run(
    `UPDATE idempotency_keys
        SET status = 'COMPLETED', response_status = $2::int, response_body = $3::jsonb
      WHERE id = $1::int`,
    [id, status, JSON.stringify(body)],
    transaction,
  );
}

module.exports = { begin, complete };