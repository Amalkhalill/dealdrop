'use strict';

const { jsonResponse, ref, resp } = require('./common');

const security = [{ cookieAuth: [] }];

const schemas = {
  Notification: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      kind: { type: 'string', enum: ['OFFER_RECEIVED', 'OFFER_EXPIRED', 'WAITLIST_CLOSED'] },
      deal_id: { type: 'integer', nullable: true },
      reservation_id: { type: 'integer', nullable: true, description: 'For OFFER_RECEIVED: the OFFERED reservation to accept or decline' },
      title: { type: 'string' },
      body: { type: 'string' },
      created_at: { type: 'string', format: 'date-time' },
      read_at: { type: 'string', format: 'date-time', nullable: true },
    },
  },
  NotificationList: {
    type: 'object',
    properties: {
      data: { type: 'array', items: ref('Notification'), description: 'Newest first' },
      unread_count: { type: 'integer' },
      server_time: { type: 'string', format: 'date-time' },
    },
  },
  NotificationRead: {
    type: 'object',
    properties: { notification: ref('Notification'), unread_count: { type: 'integer' } },
  },
  NotificationReadAll: {
    type: 'object',
    properties: { updated: { type: 'integer' }, unread_count: { type: 'integer' } },
  },
};

const paths = {
  '/notifications': {
    get: {
      tags: ['Notifications'],
      summary: 'My in-app notifications (newest first)',
      description:
        'Waitlist messages for the logged-in user only: a unit was offered to you, your offer expired, or the waitlist closed for you. ' +
        'They are written in the same database transaction as the change they describe. Page backwards with before_id.',
      security,
      parameters: [
        { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
        { name: 'unread', in: 'query', schema: { type: 'string', enum: ['true', 'false'], default: 'false' }, description: 'true = only unread' },
        { name: 'before_id', in: 'query', schema: { type: 'integer' }, description: 'Only notifications older than this id' },
      ],
      responses: { 200: jsonResponse('The notifications and the unread count', ref('NotificationList')), 400: resp('BadRequest'), 401: resp('Unauthorized') },
    },
  },
  '/notifications/{id}/read': {
    post: {
      tags: ['Notifications'],
      summary: 'Mark one of my notifications as read',
      description: 'Repeating the call is harmless. Someone else\'s notification is 404.',
      security,
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
      responses: { 200: jsonResponse('The notification', ref('NotificationRead')), 400: resp('BadRequest'), 401: resp('Unauthorized'), 404: resp('NotFound') },
    },
  },
  '/notifications/read-all': {
    post: {
      tags: ['Notifications'],
      summary: 'Mark all my notifications as read',
      security,
      responses: { 200: jsonResponse('How many were updated', ref('NotificationReadAll')), 401: resp('Unauthorized') },
    },
  },
};

module.exports = { schemas, paths };
