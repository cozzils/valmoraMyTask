'use strict';

/**
 * Servizio per la gestione dei task e delle loro relazioni (categorie e assegnatari).
 * Tutte le funzioni ricevono il client Supabase autenticato (`req.supabase`), così
 * le policy Row Level Security (RLS) di Postgres vengono sempre applicate lato database.
 */

const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  parsePositiveIntId,
  requireUuid,
  requireNonEmptyTrimmed,
  optionalTrimmed,
  optionalIsoDate,
  requireEnum,
  isPlainObject,
} = require('../utils/validators');

// Valori ammessi dai vincoli CHECK della tabella `public.tasks` e limiti di paginazione.
const TASK_STATUSES = ['todo', 'in_progress', 'done'];
const TASK_PRIORITIES = ['low', 'medium', 'high'];
const TASK_SCOPES = ['personal', 'team'];
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_TITLE_LENGTH = 150;

// Colonne esplicite selezionate dalle tabelle per evitare di esporre campi imprevisti.
const TASK_COLUMNS =
  'id, title, description, status, priority, due_date, completed_at, team_id, owner_id, created_by, created_at, updated_at';
const CATEGORY_COLUMNS = 'id, name, color, team_id, owner_id';
const PROFILE_COLUMNS = 'user_id, full_name, email, phone';

// --- Funzioni di supporto per la validazione dei dati in ingresso ---

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function isProvided(value) {
  return value !== undefined && value !== null && value !== '';
}

/**
 * Converte un parametro di paginazione (es. `limit` o `offset`) in intero valido.
 * Rifiuta valori non interi o inferiori a `min`; se supera `max`, lo limita a `max`.
 */
function parseNonNegativeInt(value, fieldName, { defaultValue, min = 0, max = null }) {
  if (!isProvided(value)) {
    return defaultValue;
  }

  let parsed;
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be an integer`);
    }
    parsed = value;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be an integer`);
    }
    parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed)) {
      throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} is out of range`);
    }
  } else {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be an integer`);
  }

  if (parsed < min) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be at least ${min}`);
  }

  if (max !== null && parsed > max) {
    return max;
  }

  return parsed;
}

/** Valida il titolo del task (obbligatorio, non vuoto e lungo al massimo 150 caratteri). */
function parseTitle(value) {
  const title = requireNonEmptyTrimmed(value, 'title');
  if (title.length > MAX_TITLE_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `title must be at most ${MAX_TITLE_LENGTH} characters`
    );
  }
  return title;
}

/** Normalizza la descrizione: `null` o stringa vuota vengono salvati come `null`. */
function parseDescription(value) {
  if (value === null) {
    return null;
  }
  const trimmed = optionalTrimmed(value, 'description');
  if (trimmed === undefined || trimmed === null || trimmed === '') {
    return null;
  }
  return trimmed;
}

/** Valida la data di scadenza in formato YYYY-MM-DD, consentendo `null` per rimuoverla. */
function parseDueDate(value, fieldName = 'due_date') {
  if (value === null) {
    return null;
  }
  const parsed = optionalIsoDate(value, fieldName);
  return parsed === undefined ? null : parsed;
}

/**
 * Valida un array opzionale di ID (es. `category_ids` o `assignee_ids`)
 * rimuovendo eventuali duplicati ma mantenendo l'ordine originale.
 */
function parseIdArray(value, fieldName, itemParser) {
  if (value === undefined || value === null) {
    return null;
  }
  if (!Array.isArray(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${fieldName} must be an array`);
  }
  const seen = new Set();
  const result = [];
  for (let i = 0; i < value.length; i += 1) {
    const parsed = itemParser(value[i], `${fieldName}[${i}]`);
    if (!seen.has(parsed)) {
      seen.add(parsed);
      result.push(parsed);
    }
  }
  return result;
}

/**
 * Costruisce il filtro PostgREST `.or()` per cercare una sottostringa (case-insensitive)
 * in `title` e `description`, evitando sia caratteri jolly LIKE imprevisti sia injection
 * nella sintassi del filtro PostgREST.
 */
function buildSearchOrFilter(search) {
  // Eseguiamo l'escape dei caratteri jolly LIKE (`%`, `_`) e del backslash per ILIKE di Postgres,
  // poi racchiudiamo tra doppi apici con escape di `\` e `"` per la grammatica `.or()` di PostgREST.
  const likeEscaped = search.replace(/[\\%_]/g, '\\$&');
  const pattern = `%${likeEscaped}%`;
  const postgrestQuoted = `"${pattern.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return `title.ilike.${postgrestQuoted},description.ilike.${postgrestQuoted}`;
}

// --- Arricchimento in batch (evita query N+1 su categorie e assegnatari) ---

/** Unisce i metadati di assegnazione con i dati del profilo (se visibile via RLS). */
function formatAssignee(row, profileById) {
  const profile = profileById.get(row.user_id) || null;
  return {
    user_id: row.user_id,
    assigned_by: row.assigned_by,
    assigned_at: row.assigned_at,
    full_name: profile ? profile.full_name : null,
    email: profile ? profile.email : null,
    phone: profile ? profile.phone : null,
  };
}

/**
 * Arricchisce una lista di task aggiungendo gli array `categories` e `assignees`.
 * Nota schema DB: `task_categories` ha una FK diretta verso `categories`, quindi il join
 * PostgREST è valido. `task_assignees.user_id` invece punta ad `auth.users` e non direttamente
 * a `public.profiles`, perciò i profili vengono caricati con una query separata in batch.
 */
async function enrichTasks(supabase, tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return [];
  }

  const taskIds = tasks.map((task) => task.id);

  const [categoriesResult, assigneesResult] = await Promise.all([
    supabase
      .from('task_categories')
      .select(`task_id, categories(${CATEGORY_COLUMNS})`)
      .in('task_id', taskIds),
    supabase
      .from('task_assignees')
      .select('task_id, user_id, assigned_by, assigned_at')
      .in('task_id', taskIds)
      .order('assigned_at', { ascending: true }),
  ]);

  if (categoriesResult.error) {
    handleSupabaseError(categoriesResult.error, 'Failed to load task categories');
  }
  if (assigneesResult.error) {
    handleSupabaseError(assigneesResult.error, 'Failed to load task assignees');
  }

  const categoryRows = categoriesResult.data || [];
  const assigneeRows = assigneesResult.data || [];

  const assigneeUserIds = [...new Set(assigneeRows.map((row) => row.user_id))];
  const profileById = new Map();

  if (assigneeUserIds.length > 0) {
    const { data: profiles, error: profilesError } = await supabase
      .from('profiles')
      .select(PROFILE_COLUMNS)
      .in('user_id', assigneeUserIds);

    if (profilesError) {
      handleSupabaseError(profilesError, 'Failed to load assignee profiles');
    }

    for (const profile of profiles || []) {
      profileById.set(profile.user_id, profile);
    }
  }

  const categoriesByTaskId = new Map();
  for (const row of categoryRows) {
    if (!row.categories) {
      continue;
    }
    const list = categoriesByTaskId.get(row.task_id) || [];
    list.push(row.categories);
    categoriesByTaskId.set(row.task_id, list);
  }

  for (const list of categoriesByTaskId.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name));
  }

  const assigneesByTaskId = new Map();
  for (const row of assigneeRows) {
    const list = assigneesByTaskId.get(row.task_id) || [];
    list.push(formatAssignee(row, profileById));
    assigneesByTaskId.set(row.task_id, list);
  }

  return tasks.map((task) => ({
    ...task,
    categories: categoriesByTaskId.get(task.id) || [],
    assignees: assigneesByTaskId.get(task.id) || [],
  }));
}

/** Versione per singolo task dell'arricchimento con categorie e assegnatari. */
async function enrichTask(supabase, task) {
  const [enriched] = await enrichTasks(supabase, [task]);
  return enriched;
}

/** Calcola l'intersezione tra gli ID task già filtrati e un nuovo insieme di ID. */
async function intersectCandidateTaskIds(currentSet, nextIds) {
  const nextSet = new Set(nextIds);
  if (currentSet === null) {
    return nextSet;
  }
  const intersected = new Set();
  for (const id of currentSet) {
    if (nextSet.has(id)) {
      intersected.add(id);
    }
  }
  return intersected;
}

// --- Operazioni CRUD e filtri sui task ---

/**
 * Elenca i task visibili all'utente (in base alle policy RLS) applicando filtri opzionali,
 * ordinamento (`due_date ASC NULLS LAST`, `created_at DESC`) e paginazione.
 */
async function listTasks(supabase, userId, filters = {}) {
  const safeFilters = isPlainObject(filters) ? filters : {};

  const scope = isProvided(safeFilters.scope)
    ? requireEnum(safeFilters.scope, TASK_SCOPES, 'scope')
    : null;
  const teamId = isProvided(safeFilters.team_id)
    ? parsePositiveIntId(safeFilters.team_id, 'team_id')
    : null;
  const status = isProvided(safeFilters.status)
    ? requireEnum(safeFilters.status, TASK_STATUSES, 'status')
    : null;
  const priority = isProvided(safeFilters.priority)
    ? requireEnum(safeFilters.priority, TASK_PRIORITIES, 'priority')
    : null;
  const categoryId = isProvided(safeFilters.category_id)
    ? parsePositiveIntId(safeFilters.category_id, 'category_id')
    : null;
  const assigneeId = isProvided(safeFilters.assignee_id)
    ? requireUuid(safeFilters.assignee_id, 'assignee_id')
    : null;
  const dueBefore = isProvided(safeFilters.due_before)
    ? optionalIsoDate(safeFilters.due_before, 'due_before')
    : null;
  const dueAfter = isProvided(safeFilters.due_after)
    ? optionalIsoDate(safeFilters.due_after, 'due_after')
    : null;
  const rawSearch = isProvided(safeFilters.search)
    ? optionalTrimmed(safeFilters.search, 'search')
    : null;
  const search = rawSearch && rawSearch.length > 0 ? rawSearch : null;

  const limit = parseNonNegativeInt(safeFilters.limit, 'limit', {
    defaultValue: DEFAULT_LIMIT,
    min: 1,
    max: MAX_LIMIT,
  });
  const offset = parseNonNegativeInt(safeFilters.offset, 'offset', {
    defaultValue: 0,
    min: 0,
    max: null,
  });

  // Impedisce combinazioni contraddittorie tra scope personale e filtro per team.
  if (scope === 'personal' && teamId !== null) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'team_id cannot be combined with scope=personal'
    );
  }

  // Se si filtra per categoria e/o assegnatario, raccogliamo prima gli ID dei task coinvolti
  // e li intersechiamo per mantenere pulite paginazione ed enrichment.
  let candidateTaskIds = null;

  if (categoryId !== null) {
    const { data: catLinks, error: catError } = await supabase
      .from('task_categories')
      .select('task_id')
      .eq('category_id', categoryId);

    if (catError) {
      handleSupabaseError(catError, 'Failed to filter tasks by category');
    }

    candidateTaskIds = await intersectCandidateTaskIds(
      candidateTaskIds,
      (catLinks || []).map((row) => row.task_id)
    );
    if (candidateTaskIds.size === 0) {
      return [];
    }
  }

  if (assigneeId !== null) {
    const { data: assigneeLinks, error: assigneeError } = await supabase
      .from('task_assignees')
      .select('task_id')
      .eq('user_id', assigneeId);

    if (assigneeError) {
      handleSupabaseError(assigneeError, 'Failed to filter tasks by assignee');
    }

    candidateTaskIds = await intersectCandidateTaskIds(
      candidateTaskIds,
      (assigneeLinks || []).map((row) => row.task_id)
    );
    if (candidateTaskIds.size === 0) {
      return [];
    }
  }

  let query = supabase.from('tasks').select(TASK_COLUMNS);

  if (scope === 'personal') {
    query = query.is('team_id', null).eq('owner_id', userId);
  } else if (scope === 'team') {
    query = query.not('team_id', 'is', null);
  }

  if (teamId !== null) {
    query = query.eq('team_id', teamId);
  }
  if (status !== null) {
    query = query.eq('status', status);
  }
  if (priority !== null) {
    query = query.eq('priority', priority);
  }
  if (dueBefore !== null) {
    query = query.lte('due_date', dueBefore);
  }
  if (dueAfter !== null) {
    query = query.gte('due_date', dueAfter);
  }
  if (candidateTaskIds !== null) {
    query = query.in('id', [...candidateTaskIds]);
  }
  if (search !== null) {
    query = query.or(buildSearchOrFilter(search));
  }

  query = query
    .order('due_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  const { data, error } = await query;
  if (error) {
    handleSupabaseError(error, 'Failed to list tasks');
  }

  return enrichTasks(supabase, data || []);
}

/**
 * Recupera un singolo task arricchito con categorie e assegnatari.
 * Restituisce 404 sia se il task non esiste sia se non è visibile tramite RLS.
 */
async function getTaskById(supabase, taskId) {
  const id = parsePositiveIntId(taskId, 'taskId');

  const { data, error } = await supabase
    .from('tasks')
    .select(TASK_COLUMNS)
    .eq('id', id)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to fetch task');
  }
  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Task not found');
  }

  return enrichTask(supabase, data);
}

/**
 * Crea un nuovo task personale o di team e collega eventuali categorie e assegnatari.
 * Vincolo DB (`chk_tasks_single_scope`): un task deve avere esattamente uno tra `team_id` e `owner_id`.
 * `created_by` viene sempre impostato dal server e `completed_at` è gestito dal trigger `trg_tasks_sync_completed_at`.
 */
async function createTask(supabase, userId, payload) {
  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  const title = parseTitle(payload.title);
  const description = hasOwn(payload, 'description')
    ? parseDescription(payload.description)
    : null;
  const status = payload.status !== undefined
    ? requireEnum(payload.status, TASK_STATUSES, 'status')
    : 'todo';
  const priority = payload.priority !== undefined
    ? requireEnum(payload.priority, TASK_PRIORITIES, 'priority')
    : 'medium';
  const dueDate = hasOwn(payload, 'due_date') ? parseDueDate(payload.due_date) : null;

  const isTeamTask = payload.team_id !== undefined && payload.team_id !== null;
  const teamId = isTeamTask ? parsePositiveIntId(payload.team_id, 'team_id') : null;
  const ownerId = isTeamTask ? null : userId;

  const categoryIds = parseIdArray(payload.category_ids, 'category_ids', parsePositiveIntId);
  const assigneeIds = parseIdArray(payload.assignee_ids, 'assignee_ids', requireUuid);

  const insertRow = {
    title,
    description,
    status,
    priority,
    due_date: dueDate,
    team_id: teamId,
    owner_id: ownerId,
    created_by: userId,
  };

  const { data: created, error } = await supabase
    .from('tasks')
    .insert(insertRow)
    .select(TASK_COLUMNS)
    .single();

  if (error) {
    handleSupabaseError(error, 'Failed to create task');
  }

  try {
    if (categoryIds && categoryIds.length > 0) {
      const { error: catError } = await supabase
        .from('task_categories')
        .insert(categoryIds.map((categoryId) => ({ task_id: created.id, category_id: categoryId })));

      if (catError) {
        handleSupabaseError(catError, 'Failed to attach categories to task');
      }
    }

    if (assigneeIds && assigneeIds.length > 0) {
      const { error: assigneeError } = await supabase
        .from('task_assignees')
        .insert(
          assigneeIds.map((assigneeId) => ({
            task_id: created.id,
            user_id: assigneeId,
            assigned_by: userId,
          }))
        );

      if (assigneeError) {
        handleSupabaseError(assigneeError, 'Failed to assign users to task');
      }
    }
  } catch (err) {
    // Rollback best-effort: se fallisce il collegamento di categorie o assegnatari
    // (es. violazione di scope), proviamo a eliminare il task appena creato per non lasciarlo orfano.
    try {
      await supabase.from('tasks').delete().eq('id', created.id);
    } catch (_rollbackError) {
      // Manteniamo l'errore originale da restituire al chiamante.
    }
    throw err;
  }

  return enrichTask(supabase, created);
}

/**
 * Determina l'`owner_id` quando un task viene spostato in scope personale (`team_id: null`).
 * Se `userId` non viene passato direttamente dalla route, lo legge dalla sessione corrente.
 */
async function resolveOwnerIdForPersonalMove(supabase, userId) {
  if (userId) {
    return requireUuid(userId, 'userId');
  }
  const { data, error } = await supabase.auth.getUser();
  if (error || !data || !data.user || !data.user.id) {
    throw new AppError(401, 'UNAUTHORIZED', 'Unable to determine task owner');
  }
  return data.user.id;
}

/**
 * Aggiorna i campi ammessi di un task, incluso l'eventuale spostamento tra scope personale e team.
 * Il trigger DB `trg_tasks_cleanup_relations_on_move` rimuove automaticamente categorie e assegnatari
 * non più compatibili dopo uno spostamento; `trg_tasks_sync_completed_at` gestisce `completed_at`.
 */
async function updateTask(supabase, taskId, payload, userId) {
  const id = parsePositiveIntId(taskId, 'taskId');

  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  // Non permettiamo al client di forzare `completed_at`: viene sincronizzato dal trigger DB in base a `status`.
  if (hasOwn(payload, 'completed_at')) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'completed_at is managed automatically based on status'
    );
  }

  const patch = {};

  if (hasOwn(payload, 'title')) {
    patch.title = parseTitle(payload.title);
  }
  if (hasOwn(payload, 'description')) {
    patch.description = parseDescription(payload.description);
  }
  if (hasOwn(payload, 'status')) {
    patch.status = requireEnum(payload.status, TASK_STATUSES, 'status');
  }
  if (hasOwn(payload, 'priority')) {
    patch.priority = requireEnum(payload.priority, TASK_PRIORITIES, 'priority');
  }
  if (hasOwn(payload, 'due_date')) {
    patch.due_date = parseDueDate(payload.due_date);
  }
  // Mantiene l'invariante personal XOR team: `team_id: null` -> personale, `team_id: int` -> di team.
  if (hasOwn(payload, 'team_id')) {
    if (payload.team_id === null) {
      patch.team_id = null;
      patch.owner_id = await resolveOwnerIdForPersonalMove(supabase, userId);
    } else {
      patch.team_id = parsePositiveIntId(payload.team_id, 'team_id');
      patch.owner_id = null;
    }
  }

  if (Object.keys(patch).length === 0) {
    throw new AppError(400, 'VALIDATION_ERROR', 'At least one valid field is required to update');
  }

  const { data, error } = await supabase
    .from('tasks')
    .update(patch)
    .eq('id', id)
    .select(TASK_COLUMNS)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to update task');
  }
  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Task not found');
  }

  return enrichTask(supabase, data);
}

/**
 * Elimina un task. Usando `.select('id')` possiamo distinguere il caso in cui
 * nessuna riga è stata eliminata (inesistente o bloccata da RLS) e restituire 404.
 */
async function deleteTask(supabase, taskId) {
  const id = parsePositiveIntId(taskId, 'taskId');

  const { data, error } = await supabase
    .from('tasks')
    .delete()
    .eq('id', id)
    .select('id');

  if (error) {
    handleSupabaseError(error, 'Failed to delete task');
  }
  if (!data || data.length === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Task not found');
  }
}

// --- Gestione associazioni task <-> categorie e task <-> assegnatari ---

/**
 * Collega una categoria al task e restituisce il task aggiornato e arricchito.
 * Il trigger DB `trg_task_categories_scope` verifica che la categoria sia globale o dello stesso scope del task.
 * Eseguito con `SECURITY DEFINER` (migration `fix_scope_triggers_security_definer`) perché `FOR SHARE` sotto RLS richiede anche permesso di UPDATE.
 */
async function addTaskCategory(supabase, taskId, categoryId) {
  const id = parsePositiveIntId(taskId, 'taskId');
  const parsedCategoryId = parsePositiveIntId(categoryId, 'category_id');

  const { error } = await supabase
    .from('task_categories')
    .insert({ task_id: id, category_id: parsedCategoryId })
    .select('task_id, category_id')
    .single();

  if (error) {
    handleSupabaseError(error, 'Failed to add category to task');
  }

  return getTaskById(supabase, id);
}

/** Rimuove il collegamento tra task e categoria; restituisce 404 se il collegamento non esiste o non è accessibile. */
async function removeTaskCategory(supabase, taskId, categoryId) {
  const id = parsePositiveIntId(taskId, 'taskId');
  const parsedCategoryId = parsePositiveIntId(categoryId, 'categoryId');

  const { data, error } = await supabase
    .from('task_categories')
    .delete()
    .eq('task_id', id)
    .eq('category_id', parsedCategoryId)
    .select('task_id');

  if (error) {
    handleSupabaseError(error, 'Failed to remove category from task');
  }
  if (!data || data.length === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Task category link not found');
  }
}

/**
 * Assegna un utente al task registrando `assigned_by` lato server e arricchisce la risposta con il profilo.
 * Il trigger DB `trg_task_assignees_scope` controlla che l'utente appartenga al team (o sia il proprietario per task personali).
 * Eseguito con `SECURITY DEFINER` (migration `fix_scope_triggers_security_definer`) così anche i membri non-admin possono assegnare task.
 */
async function addTaskAssignee(supabase, taskId, assignedByUserId, assigneeUserId) {
  const id = parsePositiveIntId(taskId, 'taskId');
  const assignerId = requireUuid(assignedByUserId, 'assigned_by');
  const targetUserId = requireUuid(assigneeUserId, 'user_id');

  const { data, error } = await supabase
    .from('task_assignees')
    .insert({
      task_id: id,
      user_id: targetUserId,
      assigned_by: assignerId,
    })
    .select('task_id, user_id, assigned_by, assigned_at')
    .single();

  if (error) {
    handleSupabaseError(error, 'Failed to assign user to task');
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('user_id', targetUserId)
    .maybeSingle();

  if (profileError) {
    handleSupabaseError(profileError, 'Failed to load assignee profile');
  }

  return {
    task_id: data.task_id,
    user_id: data.user_id,
    assigned_by: data.assigned_by,
    assigned_at: data.assigned_at,
    full_name: profile ? profile.full_name : null,
    email: profile ? profile.email : null,
    phone: profile ? profile.phone : null,
  };
}

/** Rimuove un assegnatario dal task; restituisce 404 se il collegamento non esiste o non è accessibile. */
async function removeTaskAssignee(supabase, taskId, assigneeUserId) {
  const id = parsePositiveIntId(taskId, 'taskId');
  const targetUserId = requireUuid(assigneeUserId, 'userId');

  const { data, error } = await supabase
    .from('task_assignees')
    .delete()
    .eq('task_id', id)
    .eq('user_id', targetUserId)
    .select('task_id');

  if (error) {
    handleSupabaseError(error, 'Failed to remove assignee from task');
  }
  if (!data || data.length === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Task assignee link not found');
  }
}

module.exports = {
  listTasks,
  getTaskById,
  createTask,
  updateTask,
  deleteTask,
  addTaskCategory,
  removeTaskCategory,
  addTaskAssignee,
  removeTaskAssignee,
};
