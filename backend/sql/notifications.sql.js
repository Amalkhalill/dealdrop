'use strict';

// Notification SQL (parameterized). `insert` runs on the caller's open transaction.

const { QueryTypes } = require('sequelize');
const { sequelize } = require('../src/db/sequelize');
const { describe } = require('../src/domain/notificationMessages');

const SQL = {
  // The deal title is filled in by the database ("{deal}" -> title), so it needs no extra read.
  insert: `
    INSERT INTO notifications (user_id, kind, deal_id, reservation_id, title, body)
    SELECT $1::int, $2::text, d.id, $4::int, $5::text, replace($6::text, '{deal}', d.title)
      FROM deals d WHERE d.id = $3::int
    RETURNING id`,

  list: `
    SELECT id, kind, deal_id, reservation_id, title, body, created_at, read_at
      FROM notifications
     WHERE user_id = $1::int
       AND ($2::boolean = false OR read_at IS NULL)
       AND ($3::int IS NULL OR id < $3::int)
     ORDER BY id DESC
     LIMIT $4::int`,

  unreadCount: 'SELECT count(*)::int AS n FROM notifications WHERE user_id = $1::int AND read_at IS NULL',

  // user_id in the WHERE clause: a customer can only ever touch their own rows.
  markRead: `
    UPDATE notifications SET read_at = COALESCE(read_at, clock_timestamp())
     WHERE id = $1::int AND user_id = $2::int
    RETURNING id, kind, deal_id, reservation_id, title, body, created_at, read_at`,

  markAllRead: `
    UPDATE notifications SET read_at = clock_timestamp()
     WHERE user_id = $1::int AND read_at IS NULL
    RETURNING id`,
};

const run = (sql, bind, transaction) => sequelize.query(sql, { bind, transaction, type: QueryTypes.SELECT });

// Write one notification inside the caller's transaction.
async function notify(transaction, { userId, kind, dealId, reservationId = null, offerMinutes }) {
  const { title, body } = describe(kind, { offerMinutes });
  await run(SQL.insert, [userId, kind, dealId, reservationId, title, body], transaction);
}

const list = (userId, { unreadOnly, beforeId, limit }) => run(SQL.list, [userId, !!unreadOnly, beforeId || null, limit]);
const unreadCount = async (userId) => (await run(SQL.unreadCount, [userId]))[0].n;
const markRead = async (id, userId) => (await run(SQL.markRead, [id, userId]))[0] || null;
const markAllRead = async (userId) => (await run(SQL.markAllRead, [userId])).length;

module.exports = { SQL, notify, list, unreadCount, markRead, markAllRead };
