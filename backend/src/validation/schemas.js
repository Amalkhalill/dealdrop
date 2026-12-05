'use strict';

const { z } = require('zod');
const { ROLES, DEAL_STATUS } = require('../domain/constants');

const MAX_INT = 2147483647; // PostgreSQL INTEGER ceiling; bigger ids would crash the query

// ---------------------------------------------------------------- users / auth
const email = z.string().trim().toLowerCase().email('Enter a valid email address').max(255);
const name = z.string().trim().min(1, 'Name is required').max(120);

// bcrypt only uses the first 72 BYTES of a password, so we refuse anything longer
// instead of silently ignoring the rest.
const newPassword = z.string()
  .min(8, 'Password must be at least 8 characters')
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password must be at most 72 bytes');

const register = z.object({ name, email, password: newPassword });
const login = z.object({ email, password: z.string().min(1, 'Password is required').max(200) });

const STAFF_ROLES = [ROLES.ADMIN, ROLES.DEAL_MANAGER];
const createStaff = z.object({ name, email, password: newPassword, role: z.enum(STAFF_ROLES) });

const userIdParam = z.object({ id: z.coerce.number().int().positive().max(MAX_INT) });

const updateUser = z.object({
  role: z.enum(Object.values(ROLES)).optional(),
  is_active: z.boolean().optional(),
}).refine((value) => value.role !== undefined || value.is_active !== undefined, 'Provide role and/or is_active');

const listUsers = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  role: z.enum(Object.values(ROLES)).optional(),
  is_active: z.enum(['true', 'false']).optional().transform((v) => (v === undefined ? undefined : v === 'true')),
  q: z.string().trim().max(100).optional(),
});

// ---------------------------------------------------------------- deals
// These check the TYPE and RANGE of each field. Rules that compare fields with each other
// (deal price <= original price, end after start, limit <= stock) live in dealService, because
// an edit only sends some fields and has to be checked against the saved deal.
const money = z.number().positive().max(99999999.99).multipleOf(0.01);
const isoDate = z.string().datetime({ offset: true, message: 'Use an ISO date-time such as 2026-12-31T20:00:00Z' })
  .transform((value) => new Date(value));
const imageUrl = z.string().trim().max(2048).nullable()
  .transform((value) => (value === '' ? null : value))
  .refine((value) => value === null || /^https?:\/\/\S+$/i.test(value), 'Image URL must start with http:// or https://');

const dealFields = {
  title: z.string().trim().min(1, 'Title is required').max(200),
  description: z.string().trim().max(5000),
  image_url: imageUrl,
  original_price: money,
  deal_price: money,
  total_stock: z.number().int().min(1).max(1000000),
  go_live_at: isoDate,
  ends_at: isoDate,
  per_customer_limit: z.number().int().min(1).max(100),
  hold_minutes: z.number().int().min(1).max(1440),
};

// .strict(): unknown keys (status, available_stock, created_by ...) are REJECTED, not ignored.
const createDeal = z.object({
  title: dealFields.title,
  description: dealFields.description.default(''),
  image_url: dealFields.image_url.optional(),
  original_price: dealFields.original_price,
  deal_price: dealFields.deal_price,
  total_stock: dealFields.total_stock,
  go_live_at: dealFields.go_live_at,
  ends_at: dealFields.ends_at,
  per_customer_limit: dealFields.per_customer_limit.default(2),
  hold_minutes: dealFields.hold_minutes.default(10),
}).strict();

const updateDeal = z.object(dealFields).partial().strict()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to change');

const dealIdParam = z.object({ id: z.coerce.number().int().positive().max(MAX_INT) });

const listDeals = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(Object.values(DEAL_STATUS)).optional(),
  q: z.string().trim().max(100).optional(),
  mine: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
  sort: z.enum(['go_live_desc', 'go_live_asc', 'newest']).default('go_live_desc'),
});

module.exports = {
  register, login, createStaff, userIdParam, updateUser, listUsers,
  createDeal, updateDeal, dealIdParam, listDeals,
};