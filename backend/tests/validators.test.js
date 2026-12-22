'use strict';

// Test unitari dei validatori condivisi: verificano casi validi, casi limite
// e coerenza con i vincoli CHECK del database (UUID, date, timestamp, colori, telefoni).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { AppError } = require('../src/middleware/errorHandler');
const {
  parsePositiveIntId,
  requireUuid,
  requireNonEmptyTrimmed,
  optionalTrimmed,
  optionalIsoDate,
  optionalIsoTimestamp,
  optionalHexColor,
  optionalPhone,
  requireEnum,
  pickDefined,
  isPlainObject,
} = require('../src/utils/validators');

// Helper: verifica che la funzione lanci un AppError 400 VALIDATION_ERROR sul campo atteso.
function assertValidationError(fn, expectedField) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof AppError, 'Expected AppError instance');
    assert.equal(err.status, 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    if (expectedField) {
      assert.equal(err.details?.field, expectedField);
    }
    return true;
  });
}

describe('validators', () => {
  // Controllo che il valore sia un oggetto JSON semplice (non array, null o istanze di classi).
  describe('isPlainObject', () => {
    it('accepts plain objects and null-prototype objects', () => {
      assert.equal(isPlainObject({}), true);
      assert.equal(isPlainObject({ a: 1 }), true);
      assert.equal(isPlainObject(Object.create(null)), true);
    });

    it('rejects primitives, null, arrays, and class instances', () => {
      assert.equal(isPlainObject(null), false);
      assert.equal(isPlainObject(undefined), false);
      assert.equal(isPlainObject([]), false);
      assert.equal(isPlainObject('str'), false);
      assert.equal(isPlainObject(123), false);
      assert.equal(isPlainObject(true), false);
      assert.equal(isPlainObject(new Date()), false);
      assert.equal(isPlainObject(/re/), false);
    });
  });

  // ID interi positivi sicuri (usati per teams, categories, tasks, time_logs).
  describe('parsePositiveIntId', () => {
    it('parses valid positive integers and numeric strings', () => {
      assert.equal(parsePositiveIntId(1, 'teamId'), 1);
      assert.equal(parsePositiveIntId(42, 'teamId'), 42);
      assert.equal(parsePositiveIntId('7', 'teamId'), 7);
      assert.equal(parsePositiveIntId('  009  ', 'teamId'), 9);
      assert.equal(parsePositiveIntId(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
    });

    it('rejects zero, negatives, floats, unsafe integers, and non-numeric values', () => {
      for (const bad of [0, -1, 1.5, NaN, Infinity, -Infinity, '0', '-5', '1.2', '12abc', '', ' ', null, undefined, {}, []]) {
        assertValidationError(() => parsePositiveIntId(bad, 'taskId'), 'taskId');
      }
      assertValidationError(() => parsePositiveIntId(Number.MAX_SAFE_INTEGER + 1, 'taskId'), 'taskId');
      assertValidationError(() => parsePositiveIntId('9007199254740992', 'taskId'), 'taskId');
    });
  });

  // UUID normalizzati in minuscolo (usati per user_id e owner_id).
  describe('requireUuid', () => {
    it('accepts valid UUIDs (case-insensitive, trimmed) and returns lowercase', () => {
      const upper = '  550E8400-E29B-41D4-A716-446655440000  ';
      assert.equal(requireUuid(upper, 'userId'), '550e8400-e29b-41d4-a716-446655440000');
    });

    it('rejects invalid UUIDs and non-strings', () => {
      for (const bad of ['', 'not-a-uuid', '550e8400-e29b-41d4-a716-44665544000', '550e8400-e29b-41d4-a716-44665544000g', 123, null, undefined]) {
        assertValidationError(() => requireUuid(bad, 'userId'), 'userId');
      }
    });
  });

  // Stringhe obbligatorie ripulite dagli spazi con lunghezza massima opzionale.
  describe('requireNonEmptyTrimmed', () => {
    it('trims valid strings and enforces optional maxLength', () => {
      assert.equal(requireNonEmptyTrimmed('  Alpha  ', 'name'), 'Alpha');
      assert.equal(requireNonEmptyTrimmed('abcde', 'name', 5), 'abcde');
    });

    it('rejects empty, whitespace-only, non-strings, and strings exceeding maxLength', () => {
      for (const bad of ['', '   ', '\t\n', null, undefined, 42, {}]) {
        assertValidationError(() => requireNonEmptyTrimmed(bad, 'name'), 'name');
      }
      assertValidationError(() => requireNonEmptyTrimmed('abcdef', 'name', 5), 'name');
      assert.equal(requireNonEmptyTrimmed('  abcde  ', 'name', 5), 'abcde');
    });
  });

  // Stringhe opzionali: undefined resta tale, stringa vuota/spazi diventa null.
  describe('optionalTrimmed', () => {
    it('preserves undefined, maps null/empty/whitespace to null, trims values', () => {
      assert.equal(optionalTrimmed(undefined, 'desc'), undefined);
      assert.equal(optionalTrimmed(null, 'desc'), null);
      assert.equal(optionalTrimmed('', 'desc'), null);
      assert.equal(optionalTrimmed('   ', 'desc'), null);
      assert.equal(optionalTrimmed('  hello  ', 'desc', 5), 'hello');
    });

    it('rejects non-strings and strings exceeding maxLength', () => {
      assertValidationError(() => optionalTrimmed(123, 'desc'), 'desc');
      assertValidationError(() => optionalTrimmed(true, 'desc'), 'desc');
      assertValidationError(() => optionalTrimmed('abcdef', 'desc', 5), 'desc');
    });
  });

  // Date ISO YYYY-MM-DD validate anche sul calendario reale (es. anni bisestili).
  describe('optionalIsoDate', () => {
    it('accepts undefined, null, blank, and valid calendar dates including leap day', () => {
      assert.equal(optionalIsoDate(undefined, 'due_date'), undefined);
      assert.equal(optionalIsoDate(null, 'due_date'), null);
      assert.equal(optionalIsoDate('   ', 'due_date'), null);
      assert.equal(optionalIsoDate('2024-02-29', 'due_date'), '2024-02-29');
      assert.equal(optionalIsoDate('  2026-12-31  ', 'due_date'), '2026-12-31');
    });

    it('rejects invalid calendar dates, wrong formats, and non-strings', () => {
      for (const bad of ['2025-02-29', '2026-02-30', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-5', '31-12-2026', '2026-12-31T00:00:00Z', 20261231]) {
        assertValidationError(() => optionalIsoDate(bad, 'due_date'), 'due_date');
      }
    });
  });

  // Timestamp ISO 8601 completi con fuso orario (Z oppure offset ±HH:MM).
  describe('optionalIsoTimestamp', () => {
    it('accepts undefined, null, blank, and valid ISO 8601 timestamps with Z or offset', () => {
      assert.equal(optionalIsoTimestamp(undefined, 'started_at'), undefined);
      assert.equal(optionalIsoTimestamp(null, 'started_at'), null);
      assert.equal(optionalIsoTimestamp('', 'started_at'), null);
      assert.equal(optionalIsoTimestamp('2026-05-01T10:30:00Z', 'started_at'), '2026-05-01T10:30:00Z');
      assert.equal(optionalIsoTimestamp('2026-05-01T10:30:00.123456+02:00', 'started_at'), '2026-05-01T10:30:00.123456+02:00');
      assert.equal(optionalIsoTimestamp('2024-02-29T23:59Z', 'started_at'), '2024-02-29T23:59Z');
    });

    it('rejects missing timezone, invalid calendar dates, out-of-range times, and non-strings', () => {
      for (const bad of [
        '2026-05-01',
        '2026-05-01T10:30:00',
        '2025-02-29T10:00:00Z',
        '2026-05-01T25:00:00Z',
        '2026-05-01T10:61:00Z',
        '2026-05-01T10:00:00+25:00',
        'not-a-timestamp',
        12345,
      ]) {
        assertValidationError(() => optionalIsoTimestamp(bad, 'started_at'), 'started_at');
      }
    });
  });

  // Colori esadecimali #RRGGBB per le categorie (vincolo CHECK su categories.color).
  describe('optionalHexColor', () => {
    it('accepts undefined, null, blank, and #RRGGBB hex colors', () => {
      assert.equal(optionalHexColor(undefined, 'color'), undefined);
      assert.equal(optionalHexColor(null, 'color'), null);
      assert.equal(optionalHexColor('   ', 'color'), null);
      assert.equal(optionalHexColor('#ff00aa', 'color'), '#ff00aa');
      assert.equal(optionalHexColor('  #1A2B3C  ', 'color'), '#1A2B3C');
    });

    it('rejects shorthand, alpha, missing hash, invalid chars, and non-strings', () => {
      for (const bad of ['#fff', '#12345678', '123456', '#gggggg', 'red', 0xff00aa, {}]) {
        assertValidationError(() => optionalHexColor(bad, 'color'), 'color');
      }
    });
  });

  // Numeri di telefono: 5-30 caratteri ammessi e tra 5 e 15 cifre effettive.
  describe('optionalPhone', () => {
    it('accepts undefined, null, blank, and valid phone numbers (5-30 chars, 5-15 digits)', () => {
      assert.equal(optionalPhone(undefined, 'phone'), undefined);
      assert.equal(optionalPhone(null, 'phone'), null);
      assert.equal(optionalPhone('  ', 'phone'), null);
      assert.equal(optionalPhone('+39 02 1234 5678', 'phone'), '+39 02 1234 5678');
      assert.equal(optionalPhone('  (555) 123-4567  ', 'phone'), '(555) 123-4567');
      assert.equal(optionalPhone('12345', 'phone'), '12345');
    });

    it('rejects too few/many digits, invalid characters, overlength strings, and non-strings', () => {
      for (const bad of [
        '1234',
        '1234567890123456',
        '+39 abc 12345',
        '12345/67890',
        '+'.repeat(20) + '12345678901', // 31 caratteri (oltre il limite)
        '12-3',
        12345678,
      ]) {
        assertValidationError(() => optionalPhone(bad, 'phone'), 'phone');
      }
    });
  });

  // Controllo valori ammessi per ruoli, stati, priorità e scope.
  describe('requireEnum', () => {
    it('returns the value when present in allowedValues', () => {
      assert.equal(requireEnum('in_progress', ['todo', 'in_progress', 'done'], 'status'), 'in_progress');
    });

    it('rejects values not in allowedValues or invalid allowedValues', () => {
      assertValidationError(() => requireEnum('blocked', ['todo', 'done'], 'status'), 'status');
      assertValidationError(() => requireEnum('todo', null, 'status'), 'status');
    });
  });

  // Filtra solo le chiavi consentite con valore definito (previene mass assignment).
  describe('pickDefined', () => {
    it('picks only allowed keys whose values are not undefined (keeps null)', () => {
      const picked = pickDefined(
        { name: 'Task', description: null, status: undefined, app_role: 'founder' },
        ['name', 'description', 'status']
      );
      assert.deepEqual(picked, { name: 'Task', description: null });
    });

    it('returns empty object for non-plain objects', () => {
      assert.deepEqual(pickDefined(null, ['a']), {});
      assert.deepEqual(pickDefined(['a'], ['0']), {});
    });
  });
});
