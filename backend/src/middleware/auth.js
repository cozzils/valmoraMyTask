/**
 * Middleware di autenticazione JWT tramite Supabase Auth.
 * Protegge le rotte private verificando il token Bearer e preparando un client Supabase
 * vincolato all'utente autenticato, così tutte le query rispettano le policy RLS.
 */
const { createPublicClient, createUserClient } = require('../config/supabase');
const { AppError } = require('./errorHandler');

// Estrae il token dall'header HTTP `Authorization: Bearer <token>`.
function extractBearerToken(headerValue) {
  if (typeof headerValue !== 'string') {
    return null;
  }
  const match = headerValue.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1].trim() : null;
}

/**
 * Verifica che la richiesta contenga un token Supabase valido.
 * In caso positivo imposta sulla richiesta:
 * - `req.user`: dati dell'utente restituiti da Supabase Auth;
 * - `req.accessToken`: JWT grezzo della richiesta;
 * - `req.supabase`: client Supabase con header Bearer (RLS attiva).
 */
async function requireAuth(req, res, next) {
  try {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization header'));
    }

    // Valida il JWT interrogando Supabase Auth invece di fidarsi ciecamente del payload.
    const publicClient = createPublicClient();
    const { data, error } = await publicClient.auth.getUser(token);

    if (error || !data || !data.user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired authentication token'));
    }

    // Allega utente e client RLS alla richiesta per i controller e i service successivi.
    req.user = data.user;
    req.accessToken = token;
    req.supabase = createUserClient(token);
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireAuth };
