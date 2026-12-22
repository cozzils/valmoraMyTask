/**
 * Servizio per la gestione dei profili utente (`public.profiles`).
 *
 * Tutte le funzioni ricevono come primo argomento il client Supabase associato
 * all'utente autenticato (`req.supabase`), così Postgres applica sempre le policy
 * di Row Level Security (RLS):
 * - SELECT: profilo proprio oppure profili dei compagni di team (`shares_team_with`).
 * - INSERT: solo il proprio profilo con `app_role = 'member'`.
 * - UPDATE: solo il proprio profilo; il trigger DB `trg_profiles_protect_app_role`
 *   impedisce la modifica di `app_role` da parte degli utenti autenticati.
 */

const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  requireUuid,
  optionalTrimmed,
  optionalPhone,
  pickDefined,
  isPlainObject,
} = require('../utils/validators');

// Elenco esplicito delle colonne di public.profiles (evita SELECT * non necessarie).
const PROFILE_COLUMNS = 'user_id, full_name, email, phone, app_role, created_at, updated_at';
// Limite coerente con il tipo SQL VARCHAR(120) della colonna full_name.
const FULL_NAME_MAX_LENGTH = 120;

/**
 * Normalizza e valida `full_name` in base ai vincoli della tabella `public.profiles`:
 * opzionale (null consentito), trimmed, almeno un carattere non spazio e max 120 caratteri.
 */
function normalizeFullName(value, fieldName = 'full_name') {
  if (value === null) {
    return null;
  }

  const trimmed = optionalTrimmed(value, fieldName);
  if (trimmed === undefined || trimmed === null) {
    return null;
  }

  if (!/\S/.test(trimmed)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} cannot be empty or whitespace only`);
  }

  if (trimmed.length > FULL_NAME_MAX_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be at most ${FULL_NAME_MAX_LENGTH} characters long`,
    );
  }

  return trimmed;
}

/**
 * Recupera un singolo profilo tramite UUID.
 * Usa `maybeSingle()` perché un profilo inesistente o nascosto dalla RLS
 * restituisce `data: null` senza errore: in quel caso rispondiamo con 404.
 */
async function getProfileById(supabase, userId) {
  const validUserId = requireUuid(userId, 'user_id');

  const { data, error } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('user_id', validUserId)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to fetch profile');
  }

  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Profile not found');
  }

  return data;
}

/**
 * Elenca tutti i profili visibili al chiamante secondo la RLS
 * (il proprio profilo più quelli dei colleghi con cui condivide un team),
 * ordinati alfabeticamente per nome con i valori nulli in fondo.
 */
async function listVisibleProfiles(supabase) {
  const { data, error } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .order('full_name', { ascending: true, nullsFirst: false });

  if (error) {
    handleSupabaseError(error, 'Failed to list profiles');
  }

  return data || [];
}

/**
 * Aggiorna esclusivamente i campi modificabili del profilo corrente (`full_name`, `phone`).
 * Regole di sicurezza:
 * - Rifiuta esplicitamente ogni tentativo di modificare `app_role` (403 FORBIDDEN),
 *   in aggiunta alla protezione offerta dal trigger DB `trg_profiles_protect_app_role`.
 * - Ignora `user_id` ed `email` tramite whitelist (`pickDefined`).
 * - Rifiuta patch vuote (400 VALIDATION_ERROR) e restituisce 404 se la RLS non aggiorna righe.
 */
async function updateMyProfile(supabase, userId, payload) {
  const validUserId = requireUuid(userId, 'user_id');

  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  // Difesa in profondità: blocca prima ancora di interrogare il DB eventuali modifiche al ruolo.
  if (Object.prototype.hasOwnProperty.call(payload, 'app_role')) {
    throw new AppError(403, 'FORBIDDEN', 'app_role cannot be modified');
  }

  // Whitelist esplicita: impedisce mass assignment di user_id, email o altri campi protetti.
  const allowed = pickDefined(payload, ['full_name', 'phone']);
  const updates = {};

  if (Object.prototype.hasOwnProperty.call(allowed, 'full_name')) {
    updates.full_name = normalizeFullName(allowed.full_name, 'full_name');
  }

  if (Object.prototype.hasOwnProperty.call(allowed, 'phone')) {
    updates.phone = allowed.phone === null ? null : optionalPhone(allowed.phone, 'phone');
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Provide at least one updatable field: full_name or phone',
    );
  }

  const { data, error } = await supabase
    .from('profiles')
    .update(updates)
    .eq('user_id', validUserId)
    .select(PROFILE_COLUMNS)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to update profile');
  }

  // Se nessuna riga viene restituita (assente o bloccata dalla RLS), segnaliamo 404.
  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Profile not found');
  }

  return data;
}

/**
 * Fallback idempotente per assicurare che il profilo del chiamante esista in `public.profiles`
 * nel caso il trigger `on_auth_user_created` non sia stato eseguito.
 * Imposta sempre `app_role: 'member'` (richiesto dalla policy RLS di INSERT) e usa
 * `ignoreDuplicates: true` per non sovrascrivere profili esistenti né attivare il trigger di protezione ruolo.
 */
async function ensureMyProfile(supabase, params = {}) {
  if (!isPlainObject(params)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Profile parameters must be an object');
  }

  const validUserId = requireUuid(params.userId, 'user_id');
  const email =
    params.email === undefined || params.email === null
      ? null
      : (optionalTrimmed(params.email, 'email') ?? null);
  const fullName =
    params.fullName === undefined || params.fullName === null
      ? null
      : normalizeFullName(params.fullName, 'full_name');

  const row = {
    user_id: validUserId,
    email,
    full_name: fullName,
    app_role: 'member',
  };

  const { error } = await supabase
    .from('profiles')
    .upsert(row, { onConflict: 'user_id', ignoreDuplicates: true });

  if (error) {
    handleSupabaseError(error, 'Failed to ensure profile');
  }

  return getProfileById(supabase, validUserId);
}

module.exports = {
  getProfileById,
  listVisibleProfiles,
  updateMyProfile,
  ensureMyProfile,
};
