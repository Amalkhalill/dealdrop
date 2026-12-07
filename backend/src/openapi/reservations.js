'use strict';

const { jsonBody, jsonResponse, ref, resp } = require('./common');

const security = [{ cookieAuth: [] }];
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'integer' } };
const idempotencyHeader = {
  name: 'Idempotency-Key',
  in: 'header',
  required: true,
  description: 'One random key (e.g. a UUID) per user action. Re-send the SAME key when retrying: you get the original answer back and nothing is created twice. The same key with a different request returns 409 IDEMPOTENCY_CONFLICT.',
  schema: { type: 'string', minLength: 1, maxLength: 200, example: '6f1c2a54-9d1e-4b57-8c2b-0d3b9a1f7e21' },
};

const pageParams = [
  { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
  { name: 'page_size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
];

const schemas = {
  Reservation: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      deal_id: { type: 'integer' },
      user_id: { type: 'integer' },
      quantity: { type: 'integer' },
      status: { type: 'string', enum: ['ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'OFFERED'] },
      expires_at: { type: 'string', format: 'date-time' },
      created_at: { type: 'string', format: 'date-time' },
    },
  },
  ReservationEnvelope: { type: 'object', properties: { reservation: ref('Reservation') } },
  ReservationEvent: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      from_status: { type: 'string', nullable: true },
      to_status: { type: 'string' },
      reason: { type: 'string', nullable: true },
      at: { type: 'string', format: 'date-time' },
    },
  },
  ReservationDetail: {
    type: 'object',
    properties: {
      reservation: {
        allOf: [
          ref('Reservation'),
          {
            type: 'object',
            properties: {
              deal: { type: 'object', description: 'id, title, status, deal_price, image_url, hold_minutes' },
              events: { type: 'array', items: ref('ReservationEvent'), description: 'Status history, oldest first' },
              user: { type: 'object', description: 'Staff only: id, name, email' },
            },
          },
        ],
      },
      server_time: { type: 'string', format: 'date-time', description: 'Database clock, for the hold countdown' },
    },
  },
  ReservationList: {
    type: 'object',
    properties: {
      data: { type: 'array', items: ref('Reservation') },
      page: { type: 'integer' },
      page_size: { type: 'integer' },
      total: { type: 'integer' },
      server_time: { type: 'string', format: 'date-time' },
    },
  },
  ReserveRequest: {
    type: 'object',
    required: ['quantity'],
    additionalProperties: false,
    properties: { quantity: { type: 'integer', minimum: 1, maximum: 100, example: 2 } },
  },
  LedgerEntry: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      deal_id: { type: 'integer' },
      reservation_id: { type: 'integer', nullable: true },
      entry_type: { type: 'string', enum: ['reserve', 'release', 'expire', 'confirm'] },
      delta_available: { type: 'integer' },
      delta_held: { type: 'integer' },
      delta_sold: { type: 'integer' },
      actor_id: { type: 'integer', nullable: true },
      actor_type: { type: 'string', enum: ['user', 'system'] },
      actor: { type: 'object', nullable: true },
      reason: { type: 'string' },
      created_at: { type: 'string', format: 'date-time' },
    },
  },
  DealReconciliation: {
    type: 'object',
    properties: {
      deal_id: { type: 'integer' },
      title: { type: 'string' },
      status: { type: 'string' },
      balanced: { type: 'boolean' },
      counters: { type: 'object', description: 'starting, total, available, held, sold (what the deal row says)' },
      ledger: { type: 'object', description: 'available (= starting + SUM), held, sold (what the ledger adds up to)' },
      reservations: { type: 'object', description: 'held (ACTIVE_HOLD + PAYMENT_PENDING + OFFERED), sold (CONFIRMED)' },
      invariant_ok: { type: 'boolean', description: 'available + held + sold = total' },
      non_negative_ok: { type: 'boolean' },
      differences: { type: 'array', items: { type: 'object' } },
    },
  },
  LedgerPage: {
    type: 'object',
    properties: {
      data: { type: 'array', items: ref('LedgerEntry') },
      page: { type: 'integer' },
      page_size: { type: 'integer' },
      total: { type: 'integer' },
      reconciliation: ref('DealReconciliation'),
      server_time: { type: 'string', format: 'date-time' },
    },
  },
  ReconciliationReport: {
    type: 'object',
    properties: {
      balanced: { type: 'boolean', description: 'true only if EVERY deal in scope balances' },
      total_deals: { type: 'integer' },
      unbalanced_count: { type: 'integer' },
      page: { type: 'integer' },
      page_size: { type: 'integer' },
      data: { type: 'array', items: ref('DealReconciliation'), description: 'Deals with problems first' },
      checked_at: { type: 'string', format: 'date-time' },
    },
  },
};

const paymentSchemas = {
  PayRequest: {
    type: 'object',
    properties: {
      card_number: { type: 'string', example: '4242 4242 4242 4242', description: 'Test cards: 4242 4242 4242 4242 approved, 4000 0000 0000 0002 declined, 4000 0000 0000 0119 no response for 15 s (then approved), anything else rejected as an invalid card. Never stored: only the last 4 digits are kept.' },
      payment_mode: { type: 'string', enum: ['card', 'random'], default: 'card', description: 'random is for the load script only and works only when enabled on BOTH the API and the mock.' },
    },
  },
  Payment: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      status: { type: 'string', enum: ['PENDING', 'APPROVED', 'DECLINED', 'ABANDONED', 'REFUNDED'] },
      amount: { type: 'string', example: '60.00' },
      card_last4: { type: 'string', example: '4242' },
      failure_reason: { type: 'string', nullable: true, example: 'insufficient_funds' },
    },
  },
  PayResult: {
    type: 'object',
    properties: { payment: ref('Payment'), reservation: ref('Reservation'), message: { type: 'string' } },
  },
};
Object.assign(schemas, paymentSchemas);

const paths = {
  '/deals/{id}/reservations': {
    post: {
      tags: ['Reservations'],
      summary: 'Reserve units of a LIVE deal (customers only)',
      description:
        'Puts the units on hold for the deal\'s hold time. One transaction: stock is taken with a single atomic UPDATE, ' +
        'the per-customer limit counts ACTIVE_HOLD + PAYMENT_PENDING + CONFIRMED + OFFERED, and the reservation, its history and the ledger entry commit together. ' +
        'Errors (409): SOLD_OUT, INSUFFICIENT_STOCK, LIMIT_REACHED, DEAL_NOT_LIVE, IDEMPOTENCY_CONFLICT. A replay of the same key returns 201 with header Idempotent-Replayed: true.',
      security,
      parameters: [idParam, idempotencyHeader],
      requestBody: jsonBody(ref('ReserveRequest')),
      responses: {
        201: jsonResponse('The new (or replayed) reservation', ref('ReservationEnvelope')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
  },
  '/reservations': {
    get: {
      tags: ['Reservations'],
      summary: 'List reservations (scoped by role)',
      description: 'Customer: only their own. Deal Manager: reservations on their own deals. Admin: all.',
      security,
      parameters: [
        ...pageParams,
        { name: 'status', in: 'query', schema: { type: 'string', enum: ['ACTIVE_HOLD', 'PAYMENT_PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'OFFERED'] } },
        { name: 'deal_id', in: 'query', schema: { type: 'integer' } },
        { name: 'sort', in: 'query', schema: { type: 'string', enum: ['newest', 'oldest'], default: 'newest' } },
      ],
      responses: { 200: jsonResponse('A page of reservations', ref('ReservationList')), 400: resp('BadRequest'), 401: resp('Unauthorized') },
    },
  },
  '/reservations/{id}': {
    get: {
      tags: ['Reservations'],
      summary: 'One reservation with its status history',
      description: 'Someone else\'s reservation looks like it does not exist (404). Includes server_time for the hold countdown.',
      security,
      parameters: [idParam],
      responses: { 200: jsonResponse('The reservation', ref('ReservationDetail')), 400: resp('BadRequest'), 401: resp('Unauthorized'), 404: resp('NotFound') },
    },
  },
  '/reservations/{id}/pay': {
    post: {
      tags: ['Payments'],
      summary: 'Pay for your own ACTIVE_HOLD (mock checkout)',
      description:
        'Two short transactions with the HTTP call to the payment mock in between (no lock is held during the call). ' +
        '200 = approved, the reservation is CONFIRMED. ' +
        '402 PAYMENT_DECLINED = declined or invalid card; the hold continues (or, if it expired meanwhile, the units went back to stock) and a NEW attempt needs a NEW Idempotency-Key. ' +
        '202 = the outcome is UNKNOWN (timeout, mock down, still pending): the reservation is PAYMENT_PENDING, the units STAY HELD and the worker finishes the job. A timeout is never treated as a decline. ' +
        '409 HOLD_EXPIRED / INVALID_STATE / IDEMPOTENCY_CONFLICT. The amount is computed by the server (deal price x quantity).',
      security,
      parameters: [idParam, idempotencyHeader],
      requestBody: jsonBody(ref('PayRequest')),
      responses: {
        200: jsonResponse('Approved: reservation CONFIRMED', ref('PayResult')),
        202: jsonResponse('Outcome not known yet: reservation PAYMENT_PENDING, units stay held', ref('PayResult')),
        402: jsonResponse('Declined / invalid card / abandoned', ref('Error')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
  },
  '/reservations/{id}/cancel': {
    post: {
      tags: ['Reservations'],
      summary: 'Cancel your own ACTIVE_HOLD (units go back to stock)',
      description: 'Only an ACTIVE_HOLD can be cancelled (409 INVALID_STATE otherwise). Cancel and expiry lock the same row, so exactly one of them wins.',
      security,
      parameters: [idParam],
      responses: {
        200: jsonResponse('The cancelled reservation', ref('ReservationEnvelope')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
  },
  '/deals/{id}/ledger': {
    get: {
      tags: ['Ledger'],
      summary: 'Append-only stock ledger of a deal (newest first)',
      description: 'Admin: any deal. Deal Manager: own deals. Includes this deal\'s reconciliation result.',
      security,
      parameters: [
        idParam,
        ...pageParams,
        { name: 'entry_type', in: 'query', schema: { type: 'string', enum: ['reserve', 'release', 'expire', 'confirm'] } },
      ],
      responses: {
        200: jsonResponse('A page of ledger entries', ref('LedgerPage')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'),
      },
    },
  },
  '/reports/reconciliation': {
    get: {
      tags: ['Ledger'],
      summary: 'Reconciliation report: do the stock counters equal starting stock + all ledger entries?',
      description: 'Per deal: counters vs ledger, counters vs reservations, available+held+sold=total, no negative counter. Admin: all deals. Deal Manager: own deals.',
      security,
      parameters: [{ name: 'deal_id', in: 'query', schema: { type: 'integer' } }, ...pageParams],
      responses: { 200: jsonResponse('The report', ref('ReconciliationReport')), 400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden') },
    },
  },
};

module.exports = { schemas, paths };
