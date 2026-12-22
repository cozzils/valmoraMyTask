/**
 * Factory dei client Supabase usati dal backend.
 * Distingue tre livelli di accesso:
 * - client pubblico (anon/publishable key) per login, signup, refresh e verifica token;
 * - client utente con header Authorization Bearer per applicare rigorosamente le policy RLS;
 * - client admin (secret key) riservato ad operazioni privilegiate, non configurato di default.
 */
const { createClient } = require('@supabase/supabase-js');
const { env } = require('./env');
const { AppError } = require('../middleware/errorHandler');

// Sul backend non manteniamo sessioni in memoria tra richieste HTTP diverse.
const BASE_CLIENT_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
};

// Controlla che siano presenti URL e publishable key prima di creare un client pubblico/utente.
function ensurePublicConfig() {
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new AppError(
      500,
      'SUPABASE_CONFIG_MISSING',
      'SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are not configured'
    );
  }
}

/**
 * Crea un client Supabase con chiave pubblica (nessun utente autenticato).
 * Usato per le chiamate auth pubbliche e per validare i JWT in ingresso.
 */
function createPublicClient() {
  ensurePublicConfig();
  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, BASE_CLIENT_OPTIONS);
}

/**
 * Crea un client Supabase autenticato con il JWT dell'utente.
 * Inviando l'header Authorization Bearer, PostgreSQL applica le regole RLS con `auth.uid()`.
 */
function createUserClient(accessToken) {
  ensurePublicConfig();
  if (typeof accessToken !== 'string' || !accessToken.trim()) {
    throw new AppError(401, 'UNAUTHORIZED', 'Access token is required');
  }
  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, {
    ...BASE_CLIENT_OPTIONS,
    global: {
      headers: {
        Authorization: `Bearer ${accessToken.trim()}`,
      },
    },
  });
}

/**
 * Crea un client amministrativo usando SUPABASE_SECRET_KEY (bypassa RLS).
 * Falla in modo esplicito se la chiave segreta non è configurata nel file .env.
 */
function getAdminClient() {
  if (!env.SUPABASE_SECRET_KEY) {
    throw new AppError(
      500,
      'ADMIN_KEY_MISSING',
      'SUPABASE_SECRET_KEY is not configured'
    );
  }
  if (!env.SUPABASE_URL) {
    throw new AppError(
      500,
      'SUPABASE_CONFIG_MISSING',
      'SUPABASE_URL is not configured'
    );
  }
  return createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, BASE_CLIENT_OPTIONS);
}

module.exports = {
  createPublicClient,
  createUserClient,
  getAdminClient,
};
