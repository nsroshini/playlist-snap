const logger = require('../utils/logger');

/**
 * Single place where every error in the app is turned into a response.
 * Operational errors (AppError) surface their message to the client.
 * Anything unexpected is logged with full detail server-side but the
 * client only ever sees a generic message - never a stack trace.
 */
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  const isOperational = err.isOperational === true;
  const statusCode = isOperational ? err.statusCode : 500;
  const code = isOperational ? err.code : 'INTERNAL_ERROR';
  const message = isOperational ? err.message : 'Something went wrong. Please try again.';

  logger.error('Request failed', {
    path: req.originalUrl,
    method: req.method,
    statusCode,
    code,
    // Full error only in server logs, never in the response body.
    error: err.message,
    stack: process.env.NODE_ENV === 'production' ? undefined : err.stack,
  });

  res.status(statusCode).json({
    error: {
      code,
      message,
    },
  });
};

const notFoundHandler = (req, res) => {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'This endpoint does not exist.',
    },
  });
};

module.exports = { errorHandler, notFoundHandler };
