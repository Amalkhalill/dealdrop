'use strict';

const { ZodError } = require('zod');
const AppError = require('../errors/AppError');

// validate({ body, query, params }) checks the request against zod schemas.
// The cleaned values are placed on req.valid (req.body is never trusted directly).
function validate(schemas) {
  return (req, res, next) => {
    try {
      req.valid = {};
      if (schemas.body) req.valid.body = schemas.body.parse(req.body === undefined ? {} : req.body);
      if (schemas.query) req.valid.query = schemas.query.parse(req.query);
      if (schemas.params) req.valid.params = schemas.params.parse(req.params);
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        const details = err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
        return next(new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', details));
      }
      return next(err);
    }
  };
}

module.exports = { validate };