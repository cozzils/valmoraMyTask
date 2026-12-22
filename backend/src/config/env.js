const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

function parsePort(value, fallback = 3000) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
    return parsed;
  }
  return fallback;
}

function parseCorsOrigins(value) {
  const raw = value && String(value).trim() ? String(value) : 'http://localhost:5173';
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
const SUPABASE_PUBLISHABLE_KEY = (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
const SUPABASE_SECRET_KEY = (process.env.SUPABASE_SECRET_KEY || '').trim();

const env = {
  NODE_ENV: (process.env.NODE_ENV || 'development').trim(),
  PORT: parsePort(process.env.PORT, 3000),
  CORS_ORIGINS: parseCorsOrigins(process.env.CORS_ORIGIN),
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY,
  supabaseConfigured: Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY),
};

function getMissingSupabaseVars() {
  const missing = [];
  if (!env.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!env.SUPABASE_PUBLISHABLE_KEY) missing.push('SUPABASE_PUBLISHABLE_KEY');
  return missing;
}

function assertSupabaseEnv({ throwOnMissing = false } = {}) {
  const missing = getMissingSupabaseVars();
  if (missing.length === 0) {
    return true;
  }

  const message = `Missing required Supabase environment variable(s): ${missing.join(', ')}`;
  if (throwOnMissing) {
    throw new Error(message);
  }

  if (env.NODE_ENV !== 'test') {
    console.warn(`[env] Warning: ${message}`);
  }
  return false;
}

module.exports = { env, assertSupabaseEnv };
