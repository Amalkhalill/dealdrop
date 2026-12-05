'use strict';

const { z } = require('zod');
const { ROLES } = require('../domain/constants');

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

const userIdParam = z.object({ id: z.coerce.number().int().positive() });

const updateUser = z.object({
  role: z.enum(Object.values(ROLES)).optional(),
  is_active: z.boolean().optional(),
}).refine((value) => value.role !== undefined || value.is_active !== undefined, 'Provide role and/or is_active');

const listUsers = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  role: z.enum(Object.values(ROLES)).optional(),
  is_active: z.enum(['true', 'false']).optional().transform((v) => (v === undefined ? undefined : v === 'true')),
  q: z.string().trim().max(100).optional(),
});

module.exports = { register, login, createStaff, userIdParam, updateUser, listUsers };