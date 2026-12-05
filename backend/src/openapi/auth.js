'use strict';

const { jsonBody, jsonResponse, ref, resp } = require('./common');

const cookieNote = 'Sets an HttpOnly, SameSite=Lax session cookie. In Swagger UI the browser keeps and sends it automatically.';

module.exports = {
  paths: {
    '/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Customer self-registration',
        description: `Always creates a customer (any "role" in the body is ignored). ${cookieNote}`,
        requestBody: jsonBody(ref('RegisterRequest')),
        responses: {
          201: jsonResponse('Account created and logged in', ref('UserEnvelope')),
          400: resp('BadRequest'),
          409: resp('Conflict'),
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Log in (rate-limited)',
        description: `${cookieNote} After too many wrong attempts for the same ip+email the API answers 429.`,
        requestBody: jsonBody(ref('LoginRequest')),
        responses: {
          200: jsonResponse('Logged in', ref('UserEnvelope')),
          400: resp('BadRequest'),
          401: { description: 'Invalid email or password (INVALID_CREDENTIALS)', content: { 'application/json': { schema: ref('Error') } } },
          403: { description: 'Account deactivated (ACCOUNT_DEACTIVATED)', content: { 'application/json': { schema: ref('Error') } } },
          429: resp('TooManyRequests'),
        },
      },
    },
    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Log out (revokes the session in the database)',
        security: [{ cookieAuth: [] }],
        responses: { 204: { description: 'Logged out' }, 401: resp('Unauthorized') },
      },
    },
    '/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Who am I?',
        security: [{ cookieAuth: [] }],
        responses: { 200: jsonResponse('The current user', ref('UserEnvelope')), 401: resp('Unauthorized') },
      },
    },
  },
};