'use strict';

const { jsonBody, jsonResponse, ref, resp } = require('./common');

const security = [{ cookieAuth: [] }];
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'integer' } };

const staffOnlyNote = 'Admin (any deal) or the Deal Manager who owns the deal.';

const schemas = {
  Deal: {
    type: 'object',
    description: 'Customers receive only: id, title, description, image_url, prices, total_stock, available_stock, go_live_at, ends_at, per_customer_limit, hold_minutes, status.',
    properties: {
      id: { type: 'integer' },
      created_by: { type: 'integer' },
      title: { type: 'string' },
      description: { type: 'string' },
      image_url: { type: 'string', nullable: true },
      original_price: { type: 'string', example: '200.00' },
      deal_price: { type: 'string', example: '80.00' },
      starting_stock: { type: 'integer' },
      total_stock: { type: 'integer' },
      available_stock: { type: 'integer' },
      held_stock: { type: 'integer' },
      sold_stock: { type: 'integer' },
      go_live_at: { type: 'string', format: 'date-time' },
      ends_at: { type: 'string', format: 'date-time' },
      per_customer_limit: { type: 'integer' },
      hold_minutes: { type: 'integer' },
      status: { type: 'string', enum: ['DRAFT', 'SCHEDULED', 'LIVE', 'SOLD_OUT', 'ENDED'] },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
    },
  },
  DealEnvelope: { type: 'object', properties: { deal: ref('Deal') } },
  DealWithTime: {
    type: 'object',
    properties: {
      deal: ref('Deal'),
      server_time: { type: 'string', format: 'date-time', description: 'Database clock, for correcting countdowns' },
    },
  },
  DealList: {
    type: 'object',
    properties: {
      data: { type: 'array', items: ref('Deal') },
      page: { type: 'integer' },
      page_size: { type: 'integer' },
      total: { type: 'integer' },
      server_time: { type: 'string', format: 'date-time' },
    },
  },
  CreateDealRequest: {
    type: 'object',
    required: ['title', 'original_price', 'deal_price', 'total_stock', 'go_live_at', 'ends_at'],
    additionalProperties: false,
    properties: {
      title: { type: 'string', example: 'Wireless Earbuds - 55% off' },
      description: { type: 'string', example: 'Limited flash deal' },
      image_url: { type: 'string', nullable: true, example: 'https://picsum.photos/seed/earbuds/800/500' },
      original_price: { type: 'number', example: 100 },
      deal_price: { type: 'number', example: 45 },
      total_stock: { type: 'integer', example: 50 },
      go_live_at: { type: 'string', format: 'date-time', example: '2026-12-31T20:00:00Z' },
      ends_at: { type: 'string', format: 'date-time', example: '2026-12-31T22:00:00Z' },
      per_customer_limit: { type: 'integer', default: 2 },
      hold_minutes: { type: 'integer', default: 10 },
    },
  },
  UpdateDealRequest: {
    type: 'object',
    minProperties: 1,
    additionalProperties: false,
    description: 'Same fields as create, all optional. total_stock sets starting, total and available stock together.',
    properties: {
      title: { type: 'string' },
      description: { type: 'string' },
      image_url: { type: 'string', nullable: true },
      original_price: { type: 'number' },
      deal_price: { type: 'number' },
      total_stock: { type: 'integer' },
      go_live_at: { type: 'string', format: 'date-time' },
      ends_at: { type: 'string', format: 'date-time' },
      per_customer_limit: { type: 'integer' },
      hold_minutes: { type: 'integer' },
    },
  },
};

const transitionOps = (summary, description) => ({
  tags: ['Deals'],
  summary,
  description: `${description} ${staffOnlyNote} Invalid moves return 409 INVALID_STATE.`,
  security,
  parameters: [idParam],
  responses: {
    200: jsonResponse('The deal after the change', ref('DealEnvelope')),
    400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
  },
});

const paths = {
  '/deals': {
    get: {
      tags: ['Deals'],
      summary: 'List deals (paged, filterable)',
      description: 'Customers never see DRAFT deals. Deal Managers see all non-draft deals plus their own drafts. Admins see everything.',
      security,
      parameters: [
        { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
        { name: 'page_size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
        { name: 'status', in: 'query', schema: { type: 'string', enum: ['DRAFT', 'SCHEDULED', 'LIVE', 'SOLD_OUT', 'ENDED'] } },
        { name: 'q', in: 'query', description: 'Search in the title', schema: { type: 'string' } },
        { name: 'mine', in: 'query', description: 'Only deals I created', schema: { type: 'string', enum: ['true', 'false'] } },
        { name: 'sort', in: 'query', schema: { type: 'string', enum: ['go_live_desc', 'go_live_asc', 'newest'], default: 'go_live_desc' } },
      ],
      responses: { 200: jsonResponse('A page of deals', ref('DealList')), 400: resp('BadRequest'), 401: resp('Unauthorized') },
    },
    post: {
      tags: ['Deals'],
      summary: 'Create a deal (starts as DRAFT)',
      description: 'Admin or Deal Manager. Unknown fields (status, available_stock, ...) are rejected with 400.',
      security,
      requestBody: jsonBody(ref('CreateDealRequest')),
      responses: {
        201: jsonResponse('Created', ref('DealEnvelope')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'),
      },
    },
  },
  '/deals/{id}': {
    get: {
      tags: ['Deals'],
      summary: 'Get one deal',
      description: 'Someone else\'s DRAFT looks like it does not exist (404). The response includes server_time for countdowns.',
      security,
      parameters: [idParam],
      responses: { 200: jsonResponse('The deal', ref('DealWithTime')), 400: resp('BadRequest'), 401: resp('Unauthorized'), 404: resp('NotFound') },
    },
    patch: {
      tags: ['Deals'],
      summary: 'Edit a deal (only while DRAFT or SCHEDULED)',
      description: `${staffOnlyNote} Once a deal is LIVE, SOLD_OUT or ENDED nobody can edit it, not even an Admin (409 INVALID_STATE).`,
      security,
      parameters: [idParam],
      requestBody: jsonBody(ref('UpdateDealRequest')),
      responses: {
        200: jsonResponse('Updated', ref('DealEnvelope')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
  },
  '/deals/{id}/schedule': { post: transitionOps('Schedule a deal (DRAFT -> SCHEDULED)', 'The worker makes it LIVE automatically at go_live_at. The end time must still be in the future (400 INVALID_SCHEDULE).') },
  '/deals/{id}/unschedule': { post: transitionOps('Unschedule a deal (SCHEDULED -> DRAFT)', 'Only before it has gone live.') },
  '/deals/{id}/end': { post: transitionOps('End a deal early (LIVE or SOLD_OUT -> ENDED)', 'Existing holds can still be paid within their original expiry.') },
};

module.exports = { schemas, paths };