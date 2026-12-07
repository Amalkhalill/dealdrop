'use strict';

const { jsonResponse, ref, resp } = require('./common');

const security = [{ cookieAuth: [] }];
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'integer' }, description: 'Deal id' };
const idempotencyHeader = {
  name: 'Idempotency-Key',
  in: 'header',
  required: true,
  description: 'One random key (e.g. a UUID) per user action. Re-send the SAME key when retrying: you get the original answer back (header Idempotent-Replayed: true) and nothing is created twice.',
  schema: { type: 'string', minLength: 1, maxLength: 200, example: '0b8c1d62-3f0a-4c3f-9a52-6d1f8c2f1e77' },
};

const schemas = {
  WaitlistEntry: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      deal_id: { type: 'integer' },
      status: { type: 'string', enum: ['WAITING', 'OFFERED', 'ACCEPTED', 'MISSED', 'CANCELLED', 'CLOSED'] },
      position: { type: 'integer', nullable: true, description: '1 = first in line. Only while WAITING; for a replayed join it is the position when the customer joined.' },
      offer_reservation_id: { type: 'integer', nullable: true, description: 'The OFFERED reservation, once the customer has been offered a unit' },
      offer_expires_at: { type: 'string', format: 'date-time', nullable: true, description: 'End of the exclusive window while the entry is OFFERED' },
      created_at: { type: 'string', format: 'date-time' },
      offered_at: { type: 'string', format: 'date-time', nullable: true },
      resolved_at: { type: 'string', format: 'date-time', nullable: true },
    },
  },
  WaitlistEntryEnvelope: {
    type: 'object',
    properties: { entry: ref('WaitlistEntry'), queue_length: { type: 'integer', description: 'How many customers are WAITING for this deal' } },
  },
  WaitlistCustomerView: {
    type: 'object',
    properties: {
      entry: { allOf: [ref('WaitlistEntry')], nullable: true, description: 'The caller\'s own active entry, or null' },
      queue_length: { type: 'integer' },
      server_time: { type: 'string', format: 'date-time' },
    },
  },
  WaitlistStaffEntry: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      status: { type: 'string', enum: ['WAITING', 'OFFERED'] },
      position: { type: 'integer', nullable: true },
      offer_reservation_id: { type: 'integer', nullable: true },
      offer_expires_at: { type: 'string', format: 'date-time', nullable: true },
      created_at: { type: 'string', format: 'date-time' },
      offered_at: { type: 'string', format: 'date-time', nullable: true },
      user: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string' } } },
    },
  },
  WaitlistStaffView: {
    type: 'object',
    properties: {
      queue_length: { type: 'integer' },
      entries: { type: 'array', items: ref('WaitlistStaffEntry'), description: 'Everyone still in play, in queue order' },
      server_time: { type: 'string', format: 'date-time' },
    },
  },
};

const reservationParam = { name: 'id', in: 'path', required: true, schema: { type: 'integer' }, description: 'Reservation id (the OFFERED reservation)' };

const offerSchemas = {
  OfferResult: { type: 'object', properties: { reservation: ref('Reservation') } },
};
Object.assign(schemas, offerSchemas);

const paths = {
  '/deals/{id}/waitlist': {
    get: {
      tags: ['Waitlist'],
      summary: 'See the waitlist of a deal (role-scoped)',
      description:
        'Customer: their own entry (if any), their position and the queue length, never anyone else\'s details. ' +
        'Admin: the whole queue of any deal. Deal Manager: the whole queue of their own deals (403 on someone else\'s deal).',
      security,
      parameters: [idParam],
      responses: {
        200: jsonResponse('Customer view or staff view, depending on the caller\'s role', { oneOf: [ref('WaitlistCustomerView'), ref('WaitlistStaffView')] }),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'),
      },
    },
    post: {
      tags: ['Waitlist'],
      summary: 'Join the waitlist of a SOLD_OUT deal (customers only)',
      description:
        'One entry = one unit, first come first served. A customer can be in a deal\'s queue only once. ' +
        'Errors (409): STOCK_AVAILABLE (the deal is LIVE with units: reserve instead), DEAL_NOT_LIVE, ALREADY_WAITLISTED, ' +
        'LIMIT_REACHED (holds + purchases + offers already at the per-customer limit), IDEMPOTENCY_CONFLICT. ' +
        'When a unit is released, the first customer in line is offered it (see accept-offer / decline-offer).',
      security,
      parameters: [idParam, idempotencyHeader],
      responses: {
        201: jsonResponse('The new (or replayed) waitlist entry', ref('WaitlistEntryEnvelope')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
    delete: {
      tags: ['Waitlist'],
      summary: 'Leave the waitlist (customers only, while WAITING)',
      description:
        'Cancels the caller\'s WAITING entry. Joining again later puts the customer at the END of the queue. ' +
        '404 if the caller is not waiting; 409 INVALID_STATE if they hold an active offer (accept or decline it instead).',
      security,
      parameters: [idParam, idempotencyHeader],
      responses: {
        200: jsonResponse('The cancelled entry', ref('WaitlistEntryEnvelope')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
  },
};

Object.assign(paths, {
  '/reservations/{id}/accept-offer': {
    post: {
      tags: ['Waitlist'],
      summary: 'Accept a waitlist offer (customers only, own offer only)',
      description:
        'When a unit is released and customers are waiting, the first one in line gets it as a reservation in status OFFERED, held for WAITLIST_OFFER_MINUTES (5 by default). ' +
        'Accepting turns it into a normal ACTIVE_HOLD with the deal\'s hold time; stock does not change. The customer then pays or cancels as usual. ' +
        'The clock check uses the database clock on the locked row: accepting at the very moment the offer expires has exactly one outcome. ' +
        'Errors (409): OFFER_EXPIRED, DEAL_NOT_LIVE (the deal has ended), INVALID_STATE (not an open offer), IDEMPOTENCY_CONFLICT. Someone else\'s offer is 404.',
      security,
      parameters: [reservationParam, idempotencyHeader],
      responses: {
        200: jsonResponse('The reservation, now an ACTIVE_HOLD', ref('OfferResult')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
  },
  '/reservations/{id}/decline-offer': {
    post: {
      tags: ['Waitlist'],
      summary: 'Decline a waitlist offer (customers only, own offer only)',
      description:
        'Gives the offered unit up. It goes to the next customer in line, or back to public stock when nobody is waiting. ' +
        'The decliner leaves the queue; joining again puts them at the end. The reservation becomes CANCELLED.',
      security,
      parameters: [reservationParam, idempotencyHeader],
      responses: {
        200: jsonResponse('The reservation, now CANCELLED', ref('OfferResult')),
        400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
      },
    },
  },
});

module.exports = { schemas, paths };
