'use strict';

const { z } = require('zod');
const { RESERVATION_STATUS, LEDGER_TYPE } = require('../domain/constants');

const MAX_INT = 2147483647;

const reserveBody = z.object({
  quantity: z.number().int().min(1).max(100),
}).strict();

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

module.exports = { reserveBody, reservationIdParam, listReservations, ledgerQuery, reconciliationQuery };