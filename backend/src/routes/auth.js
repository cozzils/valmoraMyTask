/**
 * Route di autenticazione montate su `/api/auth`.
 *
 * Gestisce registrazione, login, refresh del token, logout e lettura della sessione corrente
 * tramite Supabase Auth. Le operazioni pubbliche (register, login, refresh) usano il client
 * anonimo (`createPublicClient`), mentre le route protette (logout, me) richiedono `requireAuth`
 * e operano con il client autenticato `req.supabase` soggetto a RLS.
 */

const express = require('express');
const { createPublicClient } = require('../config/supabase');
const { requireAuth } = require('../middleware/auth');
const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  requireNonEmptyTrimmed,
  optionalTrimmed,
  isPlainObject,
} = require('../utils/validators');
const profilesService = require('../services/profilesService');

const router = express.Router();

// Espressione regolare essenziale per controllare la sintassi dell'email in ingresso.
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Lunghezza minima richiesta per la password in fase di registrazione.
const MIN_PASSWORD_LENGTH = 8;
// Coerente con VARCHAR(120) su public.profiles.full_name.
const FULL_NAME_MAX_LENGTH = 120;

// --- Helper di validazione locali ---

/**
 * Valida che l'email sia presente, non vuota, in minuscolo e con formato valido.
 */
function requireEmail(value) {
  const email = requireNonEmptyTrimmed(value, 'email').toLowerCase();
  if (!EMAIL_REGEX.test(email)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'email must be a valid email address');
  }
  return email;
}

/**
 * Valida la password senza applicare trim (gli spazi possono essere intenzionali).
 */
function requirePassword(value, { minLength = 1 } = {}) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'password is required');
  }
  if (value.length < minLength) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `password must be at least ${minLength} characters long`,
    );
  }
  return value;
}

/**
 * Valida il campo opzionale `full_name` prima di passarlo nei metadati di Supabase Auth,
 * usati poi dal trigger `on_auth_user_created` per popolare `public.profiles`.
 */
function validateOptionalFullName(value) {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = optionalTrimmed(value, 'full_name');
  if (trimmed === undefined || trimmed === null) {
    return null;
  }

  if (!/\S/.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'full_name cannot be empty or whitespace only');
  }

  if (trimmed.length > FULL_NAME_MAX_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `full_name must be at most ${FULL_NAME_MAX_LENGTH} characters long`,
    );
  }

  return trimmed;
}

// --- Endpoint pubblici di autenticazione ---

/**
 * POST /api/auth/register
 * Crea un nuovo account su Supabase Auth e restituisce `201 { data: { user, session } }`.
 * Il trigger DB `on_auth_user_created` crea automaticamente la riga in `public.profiles`
 * con `app_role = 'member'`: il campo `app_role` del client non viene mai accettato né inoltrato.
 */
router.post('/register', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  const email = requireEmail(req.body.email);
  const password = requirePassword(req.body.password, { minLength: MIN_PASSWORD_LENGTH });
  const fullName = validateOptionalFullName(req.body.full_name);

  // Sicurezza: non accettiamo né inoltriamo mai app_role o metadati privilegiati dal client.
  const supabase = createPublicClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: fullName ? { full_name: fullName } : {},
    },
  });

  if (error) {
    handleSupabaseError(error, 'Registration failed');
  }

  return res.status(201).json({
    data: {
      user: data?.user ?? null,
      session: data?.session ?? null,
    },
  });
});

/**
 * POST /api/auth/login
 * Autentica l'utente con email e password e restituisce `200 { data: { user, session } }`.
 */
router.post('/login', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  const email = requireEmail(req.body.email);
  const password = requirePassword(req.body.password);

  const supabase = createPublicClient();
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    handleSupabaseError(error, 'Login failed');
  }

  return res.status(200).json({
    data: {
      user: data?.user ?? null,
      session: data?.session ?? null,
    },
  });
});

/**
 * POST /api/auth/refresh
 * Rinnova la sessione scaduta o in scadenza tramite `refresh_token`.
 * Restituisce `401 UNAUTHORIZED` se Supabase non restituisce una sessione valida.
 */
router.post('/refresh', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  const refreshToken = requireNonEmptyTrimmed(req.body.refresh_token, 'refresh_token');

  const supabase = createPublicClient();
  const { data, error } = await supabase.auth.refreshSession({
    refresh_token: refreshToken,
  });

  if (error) {
    handleSupabaseError(error, 'Failed to refresh session');
  }

  if (!data || !data.session) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired refresh token');
  }

  return res.status(200).json({
    data: {
      user: data.user ?? null,
      session: data.session,
    },
  });
});

// --- Endpoint protetti (richiedono Bearer token valido) ---

/**
 * POST /api/auth/logout
 * Tenta la disconnessione della sessione sul client autenticato e risponde sempre `204`.
 * Eventuali errori remoti del token vengono ignorati per non bloccare il logout lato client.
 */
router.post('/logout', requireAuth, async (req, res) => {
  try {
    await req.supabase.auth.signOut();
  } catch {
    // Completa comunque il logout anche se la revoca remota fallisce per questo token.
  }

  return res.status(204).send();
});

/**
 * GET /api/auth/me
 * Restituisce l'utente autenticato (`req.user`) insieme al suo profilo in `public.profiles`.
 * Se la riga profilo non è ancora presente (404), restituisce `profile: null` senza fallire.
 */
router.get('/me', requireAuth, async (req, res) => {
  let profile = null;

  try {
    profile = await profilesService.getProfileById(req.supabase, req.user.id);
  } catch (err) {
    if (!(err instanceof AppError && err.status === 404)) {
      throw err;
    }
  }

  return res.status(200).json({
    data: {
      user: req.user,
      profile,
    },
  });
});

module.exports = router;
