'use strict';

const { z } = require('zod');
const { RESERVATION_STATUS, LEDGER_TYPE } = require('../domain/constants');
const { isPlausibleCard } = require('../domain/paymentRules');

const MAX_INT = 2147483647;

const reserveBody = z.object({
  quantity: z.number().int().min(1).max(100),
}).strict();

// Pay: the card number is only validated for shape here. It is never stored or logged; only its
// last 4 digits reach the database. RANDOM mode (load script only) needs no card.
const payBody = z.object({
  card_number: z.string().max(30).optional(),
  payment_mode: z.enum(['card', 'random']).default('card'),
}).strict().superRefine((value, ctx) => {
  const given = value.card_number !== undefined;
  if (given && !isPlausibleCard(value.card_number)) {
    ctx.addIssue({ code: 'custom', path: ['card_number'], message: 'Card number must have 12 to 19 digits' });
  }
  if (!given && value.payment_mode === 'card') {
    ctx.addIssue({ code: 'custom', path: ['card_number'], message: 'Card number is required' });
  }
});

const reservationIdParam = z.object({ id: z.coerce.number().int().positive().max(MAX_INT) });

const listReservations = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(Object.values(RESERVATION_STATUS)).optional(),
  deal_id: z.coerce.number().int().positive().max(MAX_INT).optional(),
  sort: z.enum(['newest', 'oldest']).default('newest'),
});

const ledgerQuery = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(200).default(50),
  entry_type: z.enum(Object.values(LEDGER_TYPE)).optional(),
});

const reconciliationQuery = z.object({
  deal_id: z.coerce.number().int().positive().max(MAX_INT).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
});

module.exports = { reserveBody, payBody, reservationIdParam, listReservations, ledgerQuery, reconciliationQuery };
