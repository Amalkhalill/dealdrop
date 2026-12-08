'use strict';

// Reading and marking notifications. Notifications are CREATED elsewhere, inside the waitlist
// transactions (see waitlistHandoff.js and reservationService.releaseHold).

const AppError = require('../errors/AppError');
const notifications = require('../../sql/notifications.sql');

async function listFor(user, { limit, unread, before_id: beforeId }) {
  const rows = await notifications.list(user.id, { unreadOnly: unread, beforeId, limit });
  return { data: rows, unread_count: await notifications.unreadCount(user.id), server_time: new Date().toISOString() };
}

async function markRead(user, id) {
  // Someone else's notification looks exactly like one that does not exist (404), like reservations do.
  const row = await notifications.markRead(id, user.id);
  if (!row) throw new AppError(404, 'NOT_FOUND', 'Notification not found');
  return { notification: row, unread_count: await notifications.unreadCount(user.id) };
}

async function markAllRead(user) {
  const updated = await notifications.markAllRead(user.id);
  return { updated, unread_count: 0 };
}

module.exports = { listFor, markRead, markAllRead };
