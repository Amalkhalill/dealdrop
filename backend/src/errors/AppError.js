'use strict';

// An error we throw on purpose. It carries the HTTP status and the
// machine-readable code from the design (SOLD_OUT, LIMIT_REACHED, ...).
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = AppError;