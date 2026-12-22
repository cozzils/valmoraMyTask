/**
 * Caricamento e validazione delle variabili d'ambiente dal file `backend/.env`.
 * Centralizza porte, origini CORS consentite e credenziali Supabase per tutto il backend.
 */
const path = require('path');
const dotenv = require('dotenv');

// Risolve sempre `backend/.env` in modo assoluto, indipendentemente dalla cartella di avvio.
// `quiet: true` evita messaggi informativi superflui nella console.
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

// Converte la porta in intero valido (1-65535); altrimenti usa il valore di default.
function parsePort(value, fallback = 3000) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
    return parsed;
  }
  return fallback;
}

// Supporta più origini CORS separate da virgola (es. frontend locale e ambiente di staging).
function parseCorsOrigins(value) {
  const raw = value && String(value).trim() ? String(value) : 'http://localhost:5173';
  return raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}

// Credenziali Supabase lette dall'ambiente (la secret key resta vuota se non necessaria).
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim();
const SUPABASE_PUBLISHABLE_KEY = (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
const SUPABASE_SECRET_KEY = (process.env.SUPABASE_SECRET_KEY || '').trim();

// Oggetto di configurazione condiviso dal resto del backend.
const env = {
  NODE_ENV: (process.env.NODE_ENV || 'development').trim(),
  PORT: parsePort(process.env.PORT, 3000),
  CORS_ORIGINS: parseCorsOrigins(process.env.CORS_ORIGIN),
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  SUPABASE_SECRET_KEY,
  // Flag comodo per capire al volo (es. in /health) se il progetto Supabase è configurato.
  supabaseConfigured: Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY),
};

// Restituisce solo i NOMI delle variabili obbligatorie mancanti, senza mai esporre valori segreti.
function getMissingSupabaseVars() {
  const missing = [];
  if (!env.SUPABASE_URL) missing.push('SUPABASE_URL');
  if (!env.SUPABASE_PUBLISHABLE_KEY) missing.push('SUPABASE_PUBLISHABLE_KEY');
  return missing;
}

/**
 * Verifica che URL e publishable key di Supabase siano impostati.
 * - Se `throwOnMissing` è true lancia un errore.
 * - Altrimenti stampa un avviso (saltato in NODE_ENV=test per mantenere puliti i test).
 */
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
