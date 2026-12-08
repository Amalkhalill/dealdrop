'use strict';

const { jsonResponse, ref, resp } = require('./common');

const security = [{ cookieAuth: [] }];

const rangeParams = [
  { name: 'from', in: 'query', schema: { type: 'string' }, description: 'Range start, included. A date (2026-12-01 = midnight UTC) or an ISO time with an offset.' },
  { name: 'to', in: 'query', schema: { type: 'string' }, description: 'Range end, NOT included. Same formats. Must be after from.' },
];

const rate = { type: 'number', nullable: true, minimum: 0, maximum: 1, description: 'A fraction, or null when there is nothing to divide by (show "-", not 0%)' };

const schemas = {
  DealAnalytics: {
    type: 'object',
    properties: {
      deal: { type: 'object', description: 'id, title, status, go_live_at, ends_at, starting_stock, total_stock' },
      stock: { type: 'object', description: 'available, held, sold (now)' },
      time_to_sell_out: {
        type: 'object',
        properties: { sold_out_at: { type: 'string', format: 'date-time', nullable: true }, seconds: { type: 'integer', nullable: true } },
        description: 'Not filtered by date. null = the deal never ran out of units.',
      },
      reservations: {
        type: 'object',
        properties: {
          confirmed: { type: 'integer' }, cancelled: { type: 'integer' }, expired: { type: 'integer' },
          open: { type: 'integer', description: 'Holds still running (ACTIVE_HOLD, PAYMENT_PENDING)' },
          finished: { type: 'integer', description: 'confirmed + cancelled + expired' },
          conversion_rate: rate, expired_rate: rate,
        },
      },
      payments: {
        type: 'object',
        properties: {
          approved: { type: 'integer' }, declined: { type: 'integer' }, abandoned: { type: 'integer' }, refunded: { type: 'integer' }, pending: { type: 'integer' },
          attempts: { type: 'integer', description: 'approved + declined + abandoned + refunded' },
          failure_rate: rate,
        },
      },
      waitlist: {
        type: 'object',
        properties: {
          joined: { type: 'integer' }, accepted: { type: 'integer' }, missed: { type: 'integer' }, cancelled: { type: 'integer' },
          closed: { type: 'integer' }, waiting: { type: 'integer' }, offered: { type: 'integer' },
          decided: { type: 'integer', description: 'accepted + missed' }, conversion_rate: rate,
        },
      },
    },
  },
  AnalyticsRange: {
    type: 'object',
    properties: { from: { type: 'string', format: 'date-time', nullable: true }, to: { type: 'string', format: 'date-time', nullable: true } },
  },
  AnalyticsSummary: {
    type: 'object',
    description: 'Totals over ALL matching deals (not just this page). Rates come from the summed counts.',
    properties: {
      deals: { type: 'integer' }, sold_out_deals: { type: 'integer' },
      average_time_to_sell_out_seconds: { type: 'integer', nullable: true },
      reservations: { type: 'object' }, payments: { type: 'object' }, waitlist: { type: 'object' },
    },
  },
  AnalyticsList: {
    type: 'object',
    properties: {
      range: ref('AnalyticsRange'),
      basis: { type: 'object', additionalProperties: { type: 'string' }, description: 'Which date each metric is filtered by' },
      summary: ref('AnalyticsSummary'),
      data: { type: 'array', items: ref('DealAnalytics') },
      page: { type: 'integer' }, page_size: { type: 'integer' }, total: { type: 'integer' },
      server_time: { type: 'string', format: 'date-time' },
    },
  },
  AnalyticsOne: {
    type: 'object',
    properties: {
      range: ref('AnalyticsRange'),
      basis: { type: 'object', additionalProperties: { type: 'string' } },
      analytics: ref('DealAnalytics'),
      server_time: { type: 'string', format: 'date-time' },
    },
  },
};

const paths = {
  '/analytics/deals': {
    get: {
      tags: ['Analytics'],
      summary: 'Per-deal analytics for staff (deals listed by go-live time)',
      description:
        'Admin: all non-draft deals. Deal Manager: only their own. Customers: 403. ' +
        'Deals are filtered by go_live_at; each metric inside a deal is filtered by its own event date (see "basis" in the answer). ' +
        'Time to sell out is never filtered. Rates are null when the denominator is 0.',
      security,
      parameters: [
        ...rangeParams,
        { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
        { name: 'page_size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
      ],
      responses: { 200: jsonResponse('Summary and one row per deal', ref('AnalyticsList')), 400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden') },
    },
  },
  '/deals/{id}/analytics': {
    get: {
      tags: ['Analytics'],
      summary: 'Analytics of one deal',
      description: 'Admin: any deal. Deal Manager: own deals (another manager\'s deal is 403). Customers: 403. Same rules as the ledger.',
      security,
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }, ...rangeParams],
      responses: { 200: jsonResponse('The deal\'s analytics', ref('AnalyticsOne')), 400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound') },
    },
  },
};

module.exports = { schemas, paths };
