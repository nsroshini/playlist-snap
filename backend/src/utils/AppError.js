/**
 * Operational error with an HTTP status code attached. Anything thrown
 * as AppError is considered "expected" and is surfaced to the client
 * with its message; anything else is treated as a bug and hidden.
 */
class AppError extends Error {
  constructor(message, statusCode = 400, code = 'BAD_REQUEST') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

module.exports = AppError;
