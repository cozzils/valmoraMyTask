/**
 * Servizio per la gestione dei time log (`public.time_logs`).
 *
 * Tutte le funzioni ricevono come primo argomento `supabase` (il client `req.supabase`
 * autenticato con il token dell'utente) in modo da far rispettare sempre le policy RLS
 * di Postgres.
 *
 * Stati validi garantiti dal vincolo `chk_time_logs_state`:
 * 1. Timer attivo (in corso): `started_at` valorizzato, `ended_at` e `duration_seconds` NULL.
 * 2. Intervallo completato: `started_at` e `ended_at` valorizzati (`ended_at >= started_at`),
 *    `duration_seconds` calcolato dal trigger `trg_time_logs_sync_fields`.
 * 3. Inserimento manuale: `started_at` e `ended_at` NULL, `duration_seconds` tra 1 e 604800.
 *
 * L'indice parziale univoco `uq_time_logs_one_running_per_user` impedisce di avere
 * piu' di un timer attivo contemporaneamente per lo stesso utente (errore Postgres `23505`).
 */
const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  parsePositiveIntId,
  requireUuid,
  optionalTrimmed,
  optionalIsoDate,
  optionalIsoTimestamp,
  isPlainObject,
} = require('../utils/validators');

// Costanti di dominio e paginazione (durata massima: 7 giorni = 604800 secondi)
const MAX_DURATION_SECONDS = 604800; // 7 giorni
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const SUMMARY_PAGE_SIZE = 1000;

// Colonne selezionate esplicitamente per evitare di esporre campi imprevisti
const SELECT_COLUMNS =
  'id, task_id, user_id, started_at, ended_at, duration_seconds, work_date, note, created_at, updated_at';
// Per il timer attivo includiamo i dati essenziali del task tramite la FK `task_id -> tasks.id`
const RUNNING_SELECT_COLUMNS = `${SELECT_COLUMNS}, tasks(id, title, status, team_id, owner_id)`;

// --- Helper di validazione e normalizzazione input ---

// Verifica la proprieta' diretta su un oggetto evitando collisioni con il prototype
function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// Nei parametri query trattiamo undefined, null e stringa vuota come filtro assente
function isEmptyQueryValue(value) {
  return value === undefined || value === null || value === '';
}

// Garantisce che il body JSON sia un oggetto semplice (esclude array, null e primitivi)
function requirePlainObjectBody(payload, message = 'Request body must be a JSON object') {
  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', message);
  }
}

// Converte e valida un intero non negativo (>= 0), accettando sia number sia stringa numerica
function parseNonNegativeInt(value, fieldName) {
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 0) {
      return value;
    }
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be a non-negative integer`);
}

// Valida e imposta i valori predefiniti di paginazione (limit tra 1 e 500, offset >= 0)
function parsePagination(filters) {
  let limit = DEFAULT_LIMIT;
  if (!isEmptyQueryValue(filters.limit)) {
    limit = parseNonNegativeInt(filters.limit, 'limit');
    if (limit < 1 || limit > MAX_LIMIT) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `limit must be an integer between 1 and ${MAX_LIMIT}`
      );
    }
  }

  let offset = 0;
  if (!isEmptyQueryValue(filters.offset)) {
    offset = parseNonNegativeInt(filters.offset, 'offset');
  }

  return { limit, offset };
}

// Converte il filtro opzionale `running` ("true"/"false" o booleano) in booleano o null
function parseRunningFilter(value) {
  if (isEmptyQueryValue(value)) {
    return null;
  }
  if (value === true || value === 'true') {
    return true;
  }
  if (value === false || value === 'false') {
    return false;
  }
  throw new AppError(400, 'VALIDATION_ERROR', 'running must be "true" or "false"');
}

// Valida una durata in secondi intera rispettando il limite del DB (max 7 giorni = 604800s)
function parseDurationSeconds(value, { allowZero = false, fieldName = 'duration_seconds' } = {}) {
  const min = allowZero ? 0 : 1;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be an integer`);
  }
  if (value < min || value > MAX_DURATION_SECONDS) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${fieldName} must be between ${min} and ${MAX_DURATION_SECONDS} seconds`
    );
  }
  return value;
}

// Richiede un timestamp ISO 8601 valido e non vuoto
function validateRequiredIsoTimestamp(value, fieldName) {
  const parsed = optionalIsoTimestamp(value, fieldName);
  if (!parsed) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be a valid ISO timestamp`);
  }
  return parsed;
}

// Richiede una data ISO (YYYY-MM-DD) valida e non vuota
function validateRequiredIsoDate(value, fieldName) {
  const parsed = optionalIsoDate(value, fieldName);
  if (!parsed) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be a valid ISO date (YYYY-MM-DD)`);
  }
  return parsed;
}

// Normalizza la nota opzionale: undefined = non toccare, null/stringa vuota = imposta a NULL
function normalizeOptionalNote(value) {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  const trimmed = optionalTrimmed(value, 'note');
  if (!trimmed) {
    return null;
  }
  return trimmed;
}

// Calcola e valida la durata tra `startedAt` ed `endedAt` (coerente con `chk_time_logs_state`)
function computeRangeDurationSeconds(startedAt, endedAt) {
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'started_at and ended_at must be valid ISO timestamps');
  }
  if (endMs < startMs) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'ended_at must be greater than or equal to started_at'
    );
  }

  const seconds = Math.round((endMs - startMs) / 1000);
  if (seconds > MAX_DURATION_SECONDS) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Time log duration cannot exceed ${MAX_DURATION_SECONDS} seconds (7 days)`
    );
  }
  return seconds;
}

// Valida i filtri condivisi tra elenco e riepilogo (task_id, user_id, intervallo from/to)
function parseCommonFilters(filters) {
  if (filters !== undefined && filters !== null && !isPlainObject(filters)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Filters must be an object');
  }
  const source = filters || {};

  const taskId = isEmptyQueryValue(source.task_id)
    ? null
    : parsePositiveIntId(source.task_id, 'task_id');
  const userId = isEmptyQueryValue(source.user_id)
    ? null
    : requireUuid(source.user_id, 'user_id');
  const from = isEmptyQueryValue(source.from)
    ? null
    : validateRequiredIsoDate(source.from, 'from');
  const to = isEmptyQueryValue(source.to)
    ? null
    : validateRequiredIsoDate(source.to, 'to');

  // Confronto lessicografico valido per stringhe in formato YYYY-MM-DD
  if (from && to && from > to) {
    throw new AppError(400, 'VALIDATION_ERROR', 'from date must be less than or equal to to date');
  }

  return { taskId, userId, from, to, raw: source };
}

// Applica i filtri comuni alla query Supabase in costruzione
function applyCommonFilters(query, { taskId, userId, from, to }) {
  let next = query;
  if (taskId !== null) {
    next = next.eq('task_id', taskId);
  }
  if (userId !== null) {
    next = next.eq('user_id', userId);
  }
  if (from !== null) {
    next = next.gte('work_date', from);
  }
  if (to !== null) {
    next = next.lte('work_date', to);
  }
  return next;
}

// Traduce l'errore di univocita' `23505` (secondo timer attivo per lo stesso utente)
// in un errore 409 esplicito; delega tutti gli altri errori al mapper generico
function handleTimeLogError(error, fallbackMessage) {
  if (error && error.code === '23505') {
    throw new AppError(
      409,
      'TIMER_ALREADY_RUNNING',
      'You already have a running timer. Stop it before starting another.'
    );
  }
  handleSupabaseError(error, fallbackMessage);
}

// --- Funzioni esposte del servizio ---

// Restituisce i time log visibili via RLS (can_access_task) con filtri e paginazione
async function listTimeLogs(supabase, filters = {}) {
  const common = parseCommonFilters(filters);
  const running = parseRunningFilter(common.raw.running);
  const { limit, offset } = parsePagination(common.raw);

  let query = supabase.from('time_logs').select(SELECT_COLUMNS);
  query = applyCommonFilters(query, common);

  // Filtro sullo stato: timer in corso oppure voci completate/manuali
  if (running === true) {
    query = query.not('started_at', 'is', null).is('ended_at', null);
  } else if (running === false) {
    query = query.or('ended_at.not.is.null,duration_seconds.not.is.null');
  }

  // Ordinamento deterministico dal giorno e creazione piu' recenti
  query = query
    .order('work_date', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(offset, offset + limit - 1);

  const { data, error } = await query;
  if (error) {
    handleSupabaseError(error, 'Failed to list time logs');
  }

  return data || [];
}

// Recupera l'eventuale timer attivo dell'utente (o null) con i dettagli base del task associato
async function getRunningTimer(supabase, userId) {
  const validUserId = requireUuid(userId, 'user_id');

  const { data, error } = await supabase
    .from('time_logs')
    .select(RUNNING_SELECT_COLUMNS)
    .eq('user_id', validUserId)
    .not('started_at', 'is', null)
    .is('ended_at', null)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to fetch running timer');
  }

  return data || null;
}

// Avvia un nuovo timer dal vivo per l'utente corrente.
// `user_id` viene impostato dal server (mai dal client) e `work_date` e' omesso
// cosi' il trigger BEFORE INSERT `trg_time_logs_sync_fields` lo calcola nel fuso 'Europe/Rome'.
async function startTimer(supabase, userId, payload) {
  const validUserId = requireUuid(userId, 'user_id');
  requirePlainObjectBody(payload);

  const taskId = parsePositiveIntId(payload.task_id, 'task_id');

  // Ora di fine e durata non sono ammesse all'avvio di un timer live
  if (hasOwn(payload, 'ended_at') && payload.ended_at !== undefined && payload.ended_at !== null) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'ended_at cannot be provided when starting a timer'
    );
  }
  if (
    hasOwn(payload, 'duration_seconds') &&
    payload.duration_seconds !== undefined &&
    payload.duration_seconds !== null
  ) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'duration_seconds cannot be provided when starting a timer'
    );
  }

  const startedAt =
    payload.started_at === undefined || payload.started_at === null
      ? new Date().toISOString()
      : validateRequiredIsoTimestamp(payload.started_at, 'started_at');

  const note = normalizeOptionalNote(payload.note);

  const row = {
    task_id: taskId,
    user_id: validUserId,
    started_at: startedAt,
    ended_at: null,
    duration_seconds: null,
    note: note === undefined ? null : note,
  };

  const { data, error } = await supabase
    .from('time_logs')
    .insert(row)
    .select(SELECT_COLUMNS)
    .single();

  if (error) {
    handleTimeLogError(error, 'Failed to start timer');
  }

  return data;
}

// Ferma un timer attivo appartenente all'utente corrente.
// Aggiorna `ended_at` (e opzionalmente `note`) lasciando al trigger DB il calcolo di
// `duration_seconds` e la sincronizzazione di `work_date`.
async function stopTimer(supabase, userId, logId, payload = {}) {
  const validUserId = requireUuid(userId, 'user_id');
  const validLogId = parsePositiveIntId(logId, 'logId');

  // Un body vuoto e' frequente quando si chiama POST /:logId/stop senza parametri
  const body = payload === undefined || payload === null ? {} : payload;
  requirePlainObjectBody(body);

  // Controllo esplicito di esistenza e proprieta' (coerente con la policy RLS user_id = auth.uid())
  const { data: existing, error: fetchError } = await supabase
    .from('time_logs')
    .select(SELECT_COLUMNS)
    .eq('id', validLogId)
    .eq('user_id', validUserId)
    .maybeSingle();

  if (fetchError) {
    handleSupabaseError(fetchError, 'Failed to fetch time log');
  }
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', 'Time log not found');
  }
  if (!existing.started_at || existing.ended_at !== null) {
    throw new AppError(400, 'TIMER_NOT_RUNNING', 'This time log is not a running timer');
  }

  const endedAt =
    body.ended_at === undefined || body.ended_at === null
      ? new Date().toISOString()
      : validateRequiredIsoTimestamp(body.ended_at, 'ended_at');

  computeRangeDurationSeconds(existing.started_at, endedAt);

  const updates = { ended_at: endedAt };
  if (hasOwn(body, 'note') && body.note !== undefined) {
    updates.note = normalizeOptionalNote(body.note);
  }

  // Il filtro `.is('ended_at', null)` protegge da race condition (doppio stop ravvicinato)
  const { data, error } = await supabase
    .from('time_logs')
    .update(updates)
    .eq('id', validLogId)
    .eq('user_id', validUserId)
    .is('ended_at', null)
    .select(SELECT_COLUMNS)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to stop timer');
  }
  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Running time log not found');
  }

  return data;
}

// Crea una voce di tempo gia' conclusa in due modalita' mutualmente esclusive:
// - Intervallo: `started_at` + `ended_at` (durata e work_date calcolati dal trigger DB)
// - Manuale: `duration_seconds` (1..604800) e `work_date` opzionale (default oggi a Roma)
async function createTimeLog(supabase, userId, payload) {
  const validUserId = requireUuid(userId, 'user_id');
  requirePlainObjectBody(payload);

  const taskId = parsePositiveIntId(payload.task_id, 'task_id');
  const note = normalizeOptionalNote(payload.note);

  const hasStarted = payload.started_at !== undefined && payload.started_at !== null;
  const hasEnded = payload.ended_at !== undefined && payload.ended_at !== null;
  const hasDuration = payload.duration_seconds !== undefined && payload.duration_seconds !== null;
  const hasWorkDate = payload.work_date !== undefined && payload.work_date !== null;

  // Rifiuta combinazioni incomplete o ambigue prima di arrivare al vincolo DB
  if (hasStarted && !hasEnded) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'started_at without ended_at is not allowed here; use POST /api/time-logs/start to start a live timer'
    );
  }
  if (!hasStarted && hasEnded) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'started_at is required when ended_at is provided'
    );
  }

  let row;
  if (hasStarted && hasEnded) {
    // Modalita' intervallo: durata e data lavoro sono derivate automaticamente dal DB
    if (hasDuration) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Do not provide duration_seconds when specifying started_at and ended_at; it is calculated automatically'
      );
    }
    if (hasWorkDate) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'work_date cannot be set manually for start/end range logs; it is derived from started_at'
      );
    }

    const startedAt = validateRequiredIsoTimestamp(payload.started_at, 'started_at');
    const endedAt = validateRequiredIsoTimestamp(payload.ended_at, 'ended_at');
    computeRangeDurationSeconds(startedAt, endedAt);

    row = {
      task_id: taskId,
      user_id: validUserId,
      started_at: startedAt,
      ended_at: endedAt,
      note: note === undefined ? null : note,
    };
  } else if (hasDuration) {
    // Modalita' manuale: nessun timestamp di inizio/fine, durata esplicita 1..604800s
    const durationSeconds = parseDurationSeconds(payload.duration_seconds, { allowZero: false });
    row = {
      task_id: taskId,
      user_id: validUserId,
      started_at: null,
      ended_at: null,
      duration_seconds: durationSeconds,
      note: note === undefined ? null : note,
    };
    if (hasWorkDate) {
      row.work_date = validateRequiredIsoDate(payload.work_date, 'work_date');
    }
  } else {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Provide either both started_at and ended_at, or duration_seconds (1..${MAX_DURATION_SECONDS})`
    );
  }

  const { data, error } = await supabase
    .from('time_logs')
    .insert(row)
    .select(SELECT_COLUMNS)
    .single();

  if (error) {
    handleTimeLogError(error, 'Failed to create time log');
  }

  return data;
}

// Modifica un time log esistente dell'utente corrente rispettandone la tipologia:
// - Vieta la riassegnazione di `task_id` o `user_id` e le patch vuote.
// - Per i log a intervallo consente di modificare `note`, `started_at`, `ended_at`.
// - Per i log manuali consente di modificare `note`, `work_date`, `duration_seconds`.
// - Per i timer attivi consente `note`, `started_at` ed eventualmente `ended_at` per fermarlo.
async function updateTimeLog(supabase, userId, logId, payload) {
  const validUserId = requireUuid(userId, 'user_id');
  const validLogId = parsePositiveIntId(logId, 'logId');
  requirePlainObjectBody(payload);

  // Impedisce lo spostamento del time log su un altro task o un altro utente
  if (hasOwn(payload, 'task_id')) {
    throw new AppError(400, 'VALIDATION_ERROR', 'task_id cannot be modified');
  }
  if (hasOwn(payload, 'user_id')) {
    throw new AppError(400, 'VALIDATION_ERROR', 'user_id cannot be modified');
  }

  const allowedKeys = ['note', 'work_date', 'duration_seconds', 'started_at', 'ended_at'];
  const providedKeys = allowedKeys.filter((key) => hasOwn(payload, key) && payload[key] !== undefined);
  if (providedKeys.length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'No valid fields provided for update');
  }

  const { data: existing, error: fetchError } = await supabase
    .from('time_logs')
    .select(SELECT_COLUMNS)
    .eq('id', validLogId)
    .eq('user_id', validUserId)
    .maybeSingle();

  if (fetchError) {
    handleSupabaseError(fetchError, 'Failed to fetch time log');
  }
  if (!existing) {
    throw new AppError(404, 'NOT_FOUND', 'Time log not found');
  }

  // Determina lo stato attuale della riga per validare la coerenza delle modifiche
  const isRunning = existing.started_at !== null && existing.ended_at === null;
  const isRange = existing.started_at !== null && existing.ended_at !== null;
  const isManual = existing.started_at === null && existing.ended_at === null;

  const updates = {};
  if (hasOwn(payload, 'note') && payload.note !== undefined) {
    updates.note = normalizeOptionalNote(payload.note);
  }

  if (isRunning) {
    // Timer in corso: si puo' aggiornare started_at oppure chiuderlo impostando ended_at
    if (hasOwn(payload, 'work_date') && payload.work_date !== undefined) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'work_date can only be edited for manual duration logs'
      );
    }
    if (hasOwn(payload, 'duration_seconds') && payload.duration_seconds !== undefined) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'duration_seconds cannot be edited on a running timer'
      );
    }

    let nextStartedAt = existing.started_at;
    if (hasOwn(payload, 'started_at') && payload.started_at !== undefined) {
      if (payload.started_at === null) {
        throw new AppError(400, 'VALIDATION_ERROR', 'started_at cannot be cleared on a running timer');
      }
      nextStartedAt = validateRequiredIsoTimestamp(payload.started_at, 'started_at');
      updates.started_at = nextStartedAt;
    }

    if (hasOwn(payload, 'ended_at') && payload.ended_at !== undefined) {
      if (payload.ended_at !== null) {
        const nextEndedAt = validateRequiredIsoTimestamp(payload.ended_at, 'ended_at');
        computeRangeDurationSeconds(nextStartedAt, nextEndedAt);
        updates.ended_at = nextEndedAt;
      }
    }
  } else if (isRange) {
    // Intervallo completato: durata e work_date restano derivate da started_at/ended_at
    if (hasOwn(payload, 'work_date') && payload.work_date !== undefined) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'work_date can only be edited for manual duration logs'
      );
    }
    if (hasOwn(payload, 'duration_seconds') && payload.duration_seconds !== undefined) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'duration_seconds can only be edited for manual duration logs; update started_at or ended_at instead'
      );
    }

    let nextStartedAt = existing.started_at;
    let nextEndedAt = existing.ended_at;

    if (hasOwn(payload, 'started_at') && payload.started_at !== undefined) {
      if (payload.started_at === null) {
        throw new AppError(400, 'VALIDATION_ERROR', 'started_at cannot be cleared on a range log');
      }
      nextStartedAt = validateRequiredIsoTimestamp(payload.started_at, 'started_at');
      updates.started_at = nextStartedAt;
    }

    if (hasOwn(payload, 'ended_at') && payload.ended_at !== undefined) {
      if (payload.ended_at === null) {
        throw new AppError(400, 'VALIDATION_ERROR', 'ended_at cannot be cleared on a range log');
      }
      nextEndedAt = validateRequiredIsoTimestamp(payload.ended_at, 'ended_at');
      updates.ended_at = nextEndedAt;
    }

    if (hasOwn(updates, 'started_at') || hasOwn(updates, 'ended_at')) {
      computeRangeDurationSeconds(nextStartedAt, nextEndedAt);
    }
  } else if (isManual) {
    // Inserimento manuale: non ammette timestamp start/end, si modificano solo durata e data
    if (hasOwn(payload, 'started_at') && payload.started_at !== undefined && payload.started_at !== null) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'started_at cannot be set on a manual duration log'
      );
    }
    if (hasOwn(payload, 'ended_at') && payload.ended_at !== undefined && payload.ended_at !== null) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'ended_at cannot be set on a manual duration log'
      );
    }

    if (hasOwn(payload, 'work_date') && payload.work_date !== undefined) {
      if (payload.work_date === null) {
        throw new AppError(400, 'VALIDATION_ERROR', 'work_date cannot be null');
      }
      updates.work_date = validateRequiredIsoDate(payload.work_date, 'work_date');
    }

    if (hasOwn(payload, 'duration_seconds') && payload.duration_seconds !== undefined) {
      if (payload.duration_seconds === null) {
        throw new AppError(400, 'VALIDATION_ERROR', 'duration_seconds cannot be null');
      }
      updates.duration_seconds = parseDurationSeconds(payload.duration_seconds, {
        allowZero: false,
      });
    }
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'No valid field changes provided for update');
  }

  const { data, error } = await supabase
    .from('time_logs')
    .update(updates)
    .eq('id', validLogId)
    .eq('user_id', validUserId)
    .select(SELECT_COLUMNS)
    .maybeSingle();

  if (error) {
    handleTimeLogError(error, 'Failed to update time log');
  }
  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Time log not found');
  }

  return data;
}

// Elimina un time log dell'utente corrente.
// `.select('id')` permette di distinguere un'eliminazione riuscita da 0 righe toccate
// (record inesistente oppure bloccato dalla RLS) restituendo 404.
async function deleteTimeLog(supabase, userId, logId) {
  const validUserId = requireUuid(userId, 'user_id');
  const validLogId = parsePositiveIntId(logId, 'logId');

  const { data, error } = await supabase
    .from('time_logs')
    .delete()
    .eq('id', validLogId)
    .eq('user_id', validUserId)
    .select('id');

  if (error) {
    handleSupabaseError(error, 'Failed to delete time log');
  }
  if (!data || data.length === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Time log not found');
  }
}

// Calcola il riepilogo aggregato (`total_seconds`, `entry_count`, `by_task`, `by_date`)
// escludendo i timer ancora in corso (`duration_seconds IS NULL`), conteggiati a parte
// in `running_count`. Usa paginazione a blocchi per evitare il limite di 1000 righe di PostgREST.
async function getSummary(supabase, filters = {}) {
  const common = parseCommonFilters(filters);

  let totalSeconds = 0;
  let entryCount = 0;
  let runningCount = 0;
  const byTaskMap = new Map();
  const byDateMap = new Map();

  let offset = 0;
  while (true) {
    let query = supabase
      .from('time_logs')
      .select('id, task_id, work_date, duration_seconds, tasks(id, title)')
      .order('id', { ascending: true })
      .range(offset, offset + SUMMARY_PAGE_SIZE - 1);

    query = applyCommonFilters(query, common);

    const { data, error } = await query;
    if (error) {
      handleSupabaseError(error, 'Failed to summarize time logs');
    }

    const rows = data || [];
    for (const row of rows) {
      // I timer attivi non hanno ancora durata e non entrano nelle somme
      if (row.duration_seconds === null || row.duration_seconds === undefined) {
        runningCount += 1;
        continue;
      }

      const seconds = row.duration_seconds;
      totalSeconds += seconds;
      entryCount += 1;

      const taskEntry = byTaskMap.get(row.task_id) || {
        task_id: row.task_id,
        task_title: row.tasks ? row.tasks.title : null,
        total_seconds: 0,
        entry_count: 0,
      };
      taskEntry.total_seconds += seconds;
      taskEntry.entry_count += 1;
      byTaskMap.set(row.task_id, taskEntry);

      const dateEntry = byDateMap.get(row.work_date) || {
        work_date: row.work_date,
        total_seconds: 0,
        entry_count: 0,
      };
      dateEntry.total_seconds += seconds;
      dateEntry.entry_count += 1;
      byDateMap.set(row.work_date, dateEntry);
    }

    if (rows.length < SUMMARY_PAGE_SIZE) {
      break;
    }
    offset += SUMMARY_PAGE_SIZE;
  }

  // Ordina task per tempo totale decrescente e date in ordine cronologico crescente
  const byTask = Array.from(byTaskMap.values()).sort(
    (a, b) => b.total_seconds - a.total_seconds || a.task_id - b.task_id
  );
  const byDate = Array.from(byDateMap.values()).sort((a, b) =>
    a.work_date.localeCompare(b.work_date)
  );

  return {
    total_seconds: totalSeconds,
    entry_count: entryCount,
    running_count: runningCount,
    by_task: byTask,
    by_date: byDate,
  };
}

module.exports = {
  listTimeLogs,
  getRunningTimer,
  startTimer,
  stopTimer,
  createTimeLog,
  updateTimeLog,
  deleteTimeLog,
  getSummary,
};
