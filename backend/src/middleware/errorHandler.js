const { env } = require('../config/env');

class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }
}

const PG_ERROR_MAP = {
  '23505': { status: 409, code: 'CONFLICT', fallback: 'Resource already exists' },
  '23503': { status: 400, code: 'INVALID_REFERENCE', fallback: 'Referenced resource does not exist' },
  '23514': { status: 400, code: 'CONSTRAINT_VIOLATION', fallback: 'Data violates a database constraint' },
  '22P02': { status: 400, code: 'INVALID_INPUT', fallback: 'Invalid input syntax' },
  '42501': { status: 403, code: 'FORBIDDEN', fallback: 'You do not have permission to perform this action' },
  PGRST116: { status: 404, code: 'NOT_FOUND', fallback: 'Requested resource was not found' },
};

function authCodeFromStatus(status) {
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 422:
      return 'VALIDATION_ERROR';
    case 429:
      return 'RATE_LIMITED';
    default:
      return status >= 500 ? 'AUTH_SERVICE_ERROR' : 'AUTH_ERROR';
  }
}

function handleSupabaseError(error, fallbackMessage = 'Database operation failed') {
  if (!error) {
    return;
  }

  if (error instanceof AppError) {
    throw error;
  }

  const mapped = error.code ? PG_ERROR_MAP[error.code] : undefined;
  if (mapped) {
    throw new AppError(
      mapped.status,
      mapped.code,
      error.message || mapped.fallback || fallbackMessage
    );
  }

  const status = error.status;
  if (Number.isInteger(status) && status >= 400 && status < 600) {
    throw new AppError(
      status,
      authCodeFromStatus(status),
      status >= 500 ? fallbackMessage : error.message || fallbackMessage
    );
  }

  throw new AppError(500, 'DATABASE_ERROR', fallbackMessage);
}

function notFoundHandler(req, res) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} not found`,
    },
  });
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  if (
    err instanceof SyntaxError &&
    (err.status === 400 || err.statusCode === 400) &&
    'body' in err
  ) {
    return res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'Invalid JSON payload',
      },
    });
  }

  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return res.status(413).json({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds the maximum allowed size',
      },
    });
  }

  const isDev = env.NODE_ENV === 'development';

  if (err instanceof AppError) {
    const status = err.status || 500;
    const payload = {
      code: err.code || (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'),
      message: err.message || (status >= 500 ? 'Internal server error' : 'Request failed'),
    };
    if (err.details !== undefined && (status < 500 || isDev)) {
      payload.details = err.details;
    }
    return res.status(status).json({ error: payload });
  }

  if (env.NODE_ENV !== 'test') {
    console.error('[error]', err);
  }

  const payload = {
    code: 'INTERNAL_ERROR',
    message: isDev && err && err.message ? err.message : 'Internal server error',
  };

  if (isDev && err && err.stack) {
    payload.details = { stack: err.stack };
  }

  return res.status(500).json({ error: payload });
}

module.exports = {
  AppError,
  handleSupabaseError,
  notFoundHandler,
  errorHandler,
};
