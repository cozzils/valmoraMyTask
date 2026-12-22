const { AppError } = require('../middleware/errorHandler');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POSITIVE_INT_REGEX = /^\d+$/;
const ISO_DATE_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const PHONE_FORMAT_REGEX = /^[+0-9() .-]{5,30}$/;

function validationError(message, field) {
  const details = field ? { field } : undefined;
  return new AppError(400, 'VALIDATION_ERROR', message, details);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function parsePositiveIntId(value, fieldName = 'id') {
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value > 0) {
      return value;
    }
    throw validationError(`${fieldName} must be a positive integer`, fieldName);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (POSITIVE_INT_REGEX.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
  }

  throw validationError(`${fieldName} must be a positive integer`, fieldName);
}

function requireUuid(value, fieldName = 'id') {
  if (typeof value !== 'string') {
    throw validationError(`${fieldName} must be a valid UUID`, fieldName);
  }
  const trimmed = value.trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw validationError(`${fieldName} must be a valid UUID`, fieldName);
  }
  return trimmed.toLowerCase();
}

function requireNonEmptyTrimmed(value, fieldName = 'field', maxLength) {
  if (typeof value !== 'string') {
    throw validationError(`${fieldName} must be a non-empty string`, fieldName);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw validationError(`${fieldName} cannot be empty`, fieldName);
  }
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw validationError(`${fieldName} must be at most ${maxLength} characters`, fieldName);
  }
  return trimmed;
}

function optionalTrimmed(value, fieldName = 'field', maxLength) {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw validationError(`${fieldName} must be a string or null`, fieldName);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (maxLength !== undefined && trimmed.length > maxLength) {
    throw validationError(`${fieldName} must be at most ${maxLength} characters`, fieldName);
  }
  return trimmed;
}

function optionalIsoDate(value, fieldName = 'date') {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw validationError(`${fieldName} must be an ISO date string (YYYY-MM-DD)`, fieldName);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const match = trimmed.match(ISO_DATE_REGEX);
  if (!match) {
    throw validationError(`${fieldName} must be in YYYY-MM-DD format`, fieldName);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) {
    throw validationError(`${fieldName} is not a valid calendar date`, fieldName);
  }
  return trimmed;
}

function optionalIsoTimestamp(value, fieldName = 'timestamp') {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw validationError(`${fieldName} must be a valid ISO timestamp string`, fieldName);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const match = trimmed.match(ISO_TIMESTAMP_REGEX);
  if (!match) {
    throw validationError(`${fieldName} must be a valid ISO 8601 timestamp`, fieldName);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day) || Number.isNaN(Date.parse(trimmed))) {
    throw validationError(`${fieldName} is not a valid timestamp`, fieldName);
  }
  return trimmed;
}

function optionalHexColor(value, fieldName = 'color') {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw validationError(`${fieldName} must be a hex color string (#RRGGBB)`, fieldName);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (!HEX_COLOR_REGEX.test(trimmed)) {
    throw validationError(`${fieldName} must match #RRGGBB format`, fieldName);
  }
  return trimmed;
}

function optionalPhone(value, fieldName = 'phone') {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw validationError(`${fieldName} must be a string or null`, fieldName);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (!PHONE_FORMAT_REGEX.test(trimmed)) {
    throw validationError(
      `${fieldName} must be 5-30 characters and contain only digits, +, spaces, (), ., or -`,
      fieldName
    );
  }
  const digitCount = trimmed.replace(/\D/g, '').length;
  if (digitCount < 5 || digitCount > 15) {
    throw validationError(`${fieldName} must contain between 5 and 15 digits`, fieldName);
  }
  return trimmed;
}

function requireEnum(value, allowedValues, fieldName = 'field') {
  if (!Array.isArray(allowedValues) || !allowedValues.includes(value)) {
    throw validationError(
      `${fieldName} must be one of: ${Array.isArray(allowedValues) ? allowedValues.join(', ') : ''}`,
      fieldName
    );
  }
  return value;
}

function pickDefined(obj, allowedKeys) {
  if (!isPlainObject(obj)) {
    return {};
  }
  const result = {};
  for (const key of allowedKeys) {
    if (obj[key] !== undefined) {
      result[key] = obj[key];
    }
  }
  return result;
}

module.exports = {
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
};
