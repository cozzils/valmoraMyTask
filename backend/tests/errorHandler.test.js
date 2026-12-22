'use strict';

// Test unitari della gestione errori: AppError, mappatura codici Postgres/PostgREST/Auth,
// risposta 404, errori di parsing JSON e oscuramento dei dettagli 500 fuori da development.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { env } = require('../src/config/env');
const {
  AppError,
  handleSupabaseError,
  notFoundHandler,
  errorHandler,
} = require('../src/middleware/errorHandler');

// Mock minimale di `res` di Express per ispezionare status HTTP e payload JSON.
function createMockRes() {
  const res = {
    statusCode: 200,
    headersSent: false,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('errorHandler', () => {
  // Verifica la struttura standard di AppError.
  describe('AppError', () => {
    it('stores status, code, message, details, and extends Error', () => {
      const err = new AppError(409, 'CONFLICT', 'Already exists', { field: 'name' });
      assert.ok(err instanceof Error);
      assert.equal(err.name, 'AppError');
      assert.equal(err.status, 409);
      assert.equal(err.code, 'CONFLICT');
      assert.equal(err.message, 'Already exists');
      assert.deepEqual(err.details, { field: 'name' });
    });
  });

  // Traduzione degli errori Supabase/Postgres/Auth in AppError con status HTTP corretto.
  describe('handleSupabaseError', () => {
    it('does nothing when error is falsy', () => {
      assert.doesNotThrow(() => handleSupabaseError(null));
      assert.doesNotThrow(() => handleSupabaseError(undefined));
    });

    it('rethrows existing AppError untouched', () => {
      const original = new AppError(418, 'TEAPOT', 'short and stout');
      assert.throws(() => handleSupabaseError(original), (err) => err === original);
    });

    it('maps Postgres and PostgREST error codes accurately', () => {
      const cases = [
        { code: '23505', status: 409, expectedCode: 'CONFLICT' },
        { code: '23503', status: 400, expectedCode: 'INVALID_REFERENCE' },
        { code: '23514', status: 400, expectedCode: 'CONSTRAINT_VIOLATION' },
        { code: '22P02', status: 400, expectedCode: 'INVALID_INPUT' },
        { code: '42501', status: 403, expectedCode: 'FORBIDDEN' },
        { code: 'PGRST116', status: 404, expectedCode: 'NOT_FOUND' },
      ];

      for (const tc of cases) {
        assert.throws(
          () => handleSupabaseError({ code: tc.code, message: `msg-${tc.code}` }),
          (err) => {
            assert.ok(err instanceof AppError);
            assert.equal(err.status, tc.status);
            assert.equal(err.code, tc.expectedCode);
            assert.equal(err.message, `msg-${tc.code}`);
            return true;
          }
        );
      }
    });

    it('maps Supabase Auth HTTP statuses and redacts 5xx auth messages', () => {
      assert.throws(
        () => handleSupabaseError({ status: 401, message: 'Invalid login credentials' }),
        (err) => {
          assert.equal(err.status, 401);
          assert.equal(err.code, 'UNAUTHORIZED');
          assert.equal(err.message, 'Invalid login credentials');
          return true;
        }
      );

      assert.throws(
        () => handleSupabaseError({ status: 422, message: 'User already registered' }),
        (err) => {
          assert.equal(err.status, 422);
          assert.equal(err.code, 'VALIDATION_ERROR');
          return true;
        }
      );

      assert.throws(
        () => handleSupabaseError({ status: 429, message: 'Too many requests' }),
        (err) => {
          assert.equal(err.status, 429);
          assert.equal(err.code, 'RATE_LIMITED');
          return true;
        }
      );

      assert.throws(
        () => handleSupabaseError({ status: 503, message: 'secret internal trace' }, 'Service unavailable'),
        (err) => {
          assert.equal(err.status, 503);
          assert.equal(err.code, 'AUTH_SERVICE_ERROR');
          assert.equal(err.message, 'Service unavailable');
          return true;
        }
      );
    });

    it('falls back to 500 DATABASE_ERROR with fallback message for unknown errors', () => {
      assert.throws(
        () => handleSupabaseError({ message: 'internal pg detail' }, 'DB failed'),
        (err) => {
          assert.equal(err.status, 500);
          assert.equal(err.code, 'DATABASE_ERROR');
          assert.equal(err.message, 'DB failed');
          return true;
        }
      );
    });
  });

  // Risposta 404 uniforme per rotte inesistenti.
  describe('notFoundHandler', () => {
    it('returns 404 JSON envelope with method and URL', () => {
      const res = createMockRes();
      notFoundHandler({ method: 'GET', originalUrl: '/api/missing' }, res);
      assert.equal(res.statusCode, 404);
      assert.deepEqual(res.body, {
        error: {
          code: 'NOT_FOUND',
          message: 'Route GET /api/missing not found',
        },
      });
    });
  });

  // Middleware Express finale: JSON malformato, payload troppo grande, redazione 500 e headersSent.
  describe('errorHandler middleware', () => {
    it('handles invalid JSON SyntaxError as 400 INVALID_JSON', () => {
      const err = new SyntaxError('Unexpected token');
      err.status = 400;
      err.body = '{bad';
      const res = createMockRes();

      errorHandler(err, {}, res, () => {});
      assert.equal(res.statusCode, 400);
      assert.deepEqual(res.body, {
        error: {
          code: 'INVALID_JSON',
          message: 'Invalid JSON payload',
        },
      });
    });

    it('handles payload too large as 413 PAYLOAD_TOO_LARGE', () => {
      const res = createMockRes();
      errorHandler({ type: 'entity.too.large', status: 413 }, {}, res, () => {});
      assert.equal(res.statusCode, 413);
      assert.equal(res.body.error.code, 'PAYLOAD_TOO_LARGE');
    });

    it('redacts 500 internal details and stacks outside development', () => {
      const previousEnv = env.NODE_ENV;
      env.NODE_ENV = 'production';
      try {
        const res = createMockRes();
        errorHandler(new Error('sensitive db password leak'), {}, res, () => {});
        assert.equal(res.statusCode, 500);
        assert.deepEqual(res.body, {
          error: {
            code: 'INTERNAL_ERROR',
            message: 'Internal server error',
          },
        });
        assert.equal('details' in res.body.error, false);

        const appErrRes = createMockRes();
        errorHandler(
          new AppError(500, 'ADMIN_KEY_MISSING', 'key missing', { secret: 'nope' }),
          {},
          appErrRes,
          () => {}
        );
        assert.equal(appErrRes.statusCode, 500);
        assert.equal('details' in appErrRes.body.error, false);
      } finally {
        env.NODE_ENV = previousEnv;
      }
    });

    it('delegates to next(err) when headers are already sent', () => {
      const err = new Error('late error');
      const res = createMockRes();
      res.headersSent = true;
      let passed;
      errorHandler(err, {}, res, (e) => {
        passed = e;
      });
      assert.equal(passed, err);
    });
  });
});
