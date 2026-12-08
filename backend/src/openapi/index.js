'use strict';

const env = require('../config/env');
const common = require('./common');
const auth = require('./auth');
const users = require('./users');
const deals = require('./deals');
const reservations = require('./reservations');
const waitlist = require('./waitlist');
const notifications = require('./notifications');
const events = require('./events');
const analytics = require('./analytics');

// The OpenAPI document. Every batch that adds endpoints adds a file here and lists it below.
const spec = {
  openapi: '3.0.3',
  info: {
    title: 'DealDrop API',
    version: '1.0.0',
    description:
      'Flash-deal reservation platform. Log in with POST /auth/login first; the session cookie is then sent automatically. ' +
      'Demo accounts: admin@dealdrop.test / Admin@12345, manager@dealdrop.test / Manager@12345, customer01@dealdrop.test / Customer@12345.',
  },
  servers: [{ url: '/' }],
  tags: [
    { name: 'Ops' },
    { name: 'Auth' },
    { name: 'Users' },
    { name: 'Deals' },
    { name: 'Reservations' },
    { name: 'Waitlist' },
    { name: 'Notifications' },
    { name: 'Realtime' },
    { name: 'Payments' },
    { name: 'Ledger' },
    { name: 'Analytics' },
  ],
  components: {
    securitySchemes: { cookieAuth: { type: 'apiKey', in: 'cookie', name: env.sessionCookieName } },
    schemas: { ...common.schemas, ...deals.schemas, ...reservations.schemas, ...waitlist.schemas, ...notifications.schemas, ...analytics.schemas },
    responses: common.responses,
  },
  paths: {
    '/health': {
      get: {
        tags: ['Ops'],
        summary: 'Health check (PostgreSQL and Redis)',
        responses: {
          200: common.jsonResponse('Everything is up', { type: 'object' }),
          503: common.jsonResponse('A dependency is down', { type: 'object' }),
        },
      },
    },
    ...auth.paths,
    ...users.paths,
    ...deals.paths,
    ...reservations.paths,
    ...waitlist.paths,
    ...notifications.paths,
    ...events.paths,
    ...analytics.paths,
  },
};

module.exports = spec;
