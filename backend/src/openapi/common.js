'use strict';

const jsonBody = (schema) => ({ required: true, content: { 'application/json': { schema } } });
const jsonResponse = (description, schema) => ({ description, content: { 'application/json': { schema } } });
const errorResponse = (description) => jsonResponse(description, { $ref: '#/components/schemas/Error' });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const resp = (name) => ({ $ref: `#/components/responses/${name}` });

const schemas = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {
          code: { type: 'string', example: 'NOT_FOUND' },
          message: { type: 'string' },
          details: { type: 'array', items: { type: 'object' } },
        },
      },
    },
  },
  User: {
    type: 'object',
    properties: {
      id: { type: 'integer', example: 7 },
      name: { type: 'string', example: 'Customer 01' },
      email: { type: 'string', format: 'email', example: 'customer01@dealdrop.test' },
      role: { type: 'string', enum: ['admin', 'deal_manager', 'customer'] },
      is_active: { type: 'boolean' },
    },
  },
  UserEnvelope: { type: 'object', properties: { user: ref('User') } },
  UserList: {
    type: 'object',
    properties: {
      data: { type: 'array', items: ref('User') },
      page: { type: 'integer' },
      page_size: { type: 'integer' },
      total: { type: 'integer' },
    },
  },
  RegisterRequest: {
    type: 'object',
    required: ['name', 'email', 'password'],
    properties: {
      name: { type: 'string', example: 'Sara Khan' },
      email: { type: 'string', format: 'email', example: 'sara@example.com' },
      password: { type: 'string', minLength: 8, maxLength: 72, example: 'S3cret-pass' },
    },
  },
  LoginRequest: {
    type: 'object',
    required: ['email', 'password'],
    properties: {
      email: { type: 'string', format: 'email', example: 'customer01@dealdrop.test' },
      password: { type: 'string', example: 'Customer@12345' },
    },
  },
  CreateUserRequest: {
    type: 'object',
    required: ['name', 'email', 'password', 'role'],
    properties: {
      name: { type: 'string' },
      email: { type: 'string', format: 'email' },
      password: { type: 'string', minLength: 8, maxLength: 72 },
      role: { type: 'string', enum: ['admin', 'deal_manager'] },
    },
  },
  UpdateUserRequest: {
    type: 'object',
    minProperties: 1,
    properties: {
      role: { type: 'string', enum: ['admin', 'deal_manager', 'customer'] },
      is_active: { type: 'boolean' },
    },
  },
};

const responses = {
  BadRequest: errorResponse('Validation failed (VALIDATION_ERROR, INVALID_JSON)'),
  Unauthorized: errorResponse('Not logged in, session expired/revoked, or account deactivated (UNAUTHENTICATED)'),
  Forbidden: errorResponse('The role is not allowed to do this (FORBIDDEN)'),
  NotFound: errorResponse('Not found, or not visible to this user (NOT_FOUND)'),
  Conflict: errorResponse('Conflict (EMAIL_TAKEN, LAST_ADMIN, INVALID_STATE)'),
  TooManyRequests: errorResponse('Rate limited (RATE_LIMITED). See the Retry-After header.'),
};

module.exports = { jsonBody, jsonResponse, ref, resp, schemas, responses };