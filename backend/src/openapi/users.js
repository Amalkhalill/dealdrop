'use strict';

const { jsonBody, jsonResponse, ref, resp } = require('./common');

const adminOnly = 'Admin only.';
const security = [{ cookieAuth: [] }];

module.exports = {
  paths: {
    '/users': {
      post: {
        tags: ['Users'],
        summary: 'Create a staff account (admin or deal_manager)',
        description: adminOnly,
        security,
        requestBody: jsonBody(ref('CreateUserRequest')),
        responses: {
          201: jsonResponse('Created', ref('UserEnvelope')),
          400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 409: resp('Conflict'),
        },
      },
      get: {
        tags: ['Users'],
        summary: 'List users (paged, filterable)',
        description: adminOnly,
        security,
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
          { name: 'page_size', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          { name: 'role', in: 'query', schema: { type: 'string', enum: ['admin', 'deal_manager', 'customer'] } },
          { name: 'is_active', in: 'query', schema: { type: 'string', enum: ['true', 'false'] } },
          { name: 'q', in: 'query', description: 'Search in name and email', schema: { type: 'string' } },
        ],
        responses: {
          200: jsonResponse('A page of users', ref('UserList')),
          400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'),
        },
      },
    },
    '/users/{id}': {
      patch: {
        tags: ['Users'],
        summary: 'Change a user\'s role and/or activate/deactivate them',
        description: `${adminOnly} Deactivating revokes every open session immediately. The last active admin cannot be deactivated or demoted (409 LAST_ADMIN).`,
        security,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        requestBody: jsonBody(ref('UpdateUserRequest')),
        responses: {
          200: jsonResponse('Updated', ref('UserEnvelope')),
          400: resp('BadRequest'), 401: resp('Unauthorized'), 403: resp('Forbidden'), 404: resp('NotFound'), 409: resp('Conflict'),
        },
      },
    },
  },
};