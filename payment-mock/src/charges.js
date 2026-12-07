'use strict';

// All SQLite access of the mock. better-sqlite3 is synchronous and there is one writer, so every
// function here is atomic.
function createStore(db, { noResponseMs = 15000, now = () => new Date() } = {}) {
  const iso = (date) => date.toISOString();

  const selectOne = db.prepare('SELECT * FROM charges WHERE idempotency_key = ?');
  // INSERT OR IGNORE: the PRIMARY KEY (the idempotency key) decides. A repeated key inserts nothing.
  const insertOne = db.prepare(`
    INSERT OR IGNORE INTO charges
      (idempotency_key, reservation_id, amount, card_last4, status, final_status, failure_reason, created_at, completes_at)
    VALUES
      (@idempotency_key, @reservation_id, @amount, @card_last4, @status, @final_status, @failure_reason, @created_at, @completes_at)`);
  // The "silent" charge turns into its final status once its time has come (checked on every read).
  const finalizeDue = db.prepare(`
    UPDATE charges SET status = final_status
     WHERE idempotency_key = @key AND status = 'pending' AND final_status IS NOT NULL AND completes_at <= @now`);
  const cancelPending = db.prepare(`
    UPDATE charges SET status = 'cancelled', failure_reason = 'cancelled'
     WHERE idempotency_key = ? AND status = 'pending'`);
  const refundApproved = db.prepare(`
    UPDATE charges SET status = 'refunded', refunded_at = ?
     WHERE idempotency_key = ? AND status = 'approved'`);

  function get(key) {
    finalizeDue.run({ key, now: iso(now()) });
    return selectOne.get(key) || null;
  }

  function create({ key, reservationId, amount, cardLast4, outcome }) {
    const createdAt = now();
    const immediate = outcome.kind !== 'delayed_approval';
    const info = insertOne.run({
      idempotency_key: key,
      reservation_id: reservationId,
      amount,
      card_last4: cardLast4,
      status: immediate ? outcome.kind : 'pending',
      final_status: immediate ? null : 'approved',
      failure_reason: outcome.failure_reason || null,
      created_at: iso(createdAt),
      completes_at: immediate ? null : iso(new Date(createdAt.getTime() + noResponseMs)),
    });
    return { created: info.changes === 1, charge: get(key) };
  }

  // Cancelling is only possible while the charge is still pending. A cancelled charge is final:
  // it can never turn into an approval later.
  function cancel(key) {
    const row = get(key);
    if (!row) return null;
    if (row.status === 'pending') {
      cancelPending.run(key);
      return { charge: selectOne.get(key), applied: true };
    }
    return { charge: row, applied: false };
  }

  // Refunding is safe to repeat: an already refunded charge answers "ok" again.
  function refund(key) {
    const row = get(key);
    if (!row) return null;
    if (row.status === 'approved') {
      refundApproved.run(iso(now()), key);
      return { charge: selectOne.get(key), ok: true };
    }
    return { charge: row, ok: row.status === 'refunded' };
  }

  // What the outside world sees. The card number is never part of it (it is never stored).
  function view(row) {
    return {
      idempotency_key: row.idempotency_key,
      reservation_id: row.reservation_id,
      amount: Number(row.amount).toFixed(2),
      card_last4: row.card_last4,
      status: row.status,
      failure_reason: row.failure_reason,
      created_at: row.created_at,
      completes_at: row.completes_at,
      refunded_at: row.refunded_at,
    };
  }

  return { get, create, cancel, refund, view };
}

module.exports = { createStore };
