'use strict';

/**
 * Servizio per la gestione delle categorie (`public.categories`).
 *
 * Ogni funzione riceve come primo parametro il client Supabase legato all'utente
 * autenticato (`req.supabase`), così PostgreSQL applica sempre le policy RLS.
 *
 * Ambiti (scope) supportati dallo schema DB:
 * - global:   `team_id IS NULL AND owner_id IS NULL` (sola lettura per gli utenti)
 * - personal: `team_id IS NULL AND owner_id = auth.uid()`
 * - team:     `team_id = <id> AND owner_id IS NULL`
 *
 * Il vincolo `chk_categories_not_both_scopes` impedisce che entrambi i campi siano
 * valorizzati e il trigger `trg_categories_immutable_scope` rende lo scope immutabile
 * dopo la creazione.
 */

const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  parsePositiveIntId,
  requireNonEmptyTrimmed,
  optionalHexColor,
  requireEnum,
  isPlainObject,
} = require('../utils/validators');

// Colonne esposte nelle risposte API e limiti coerenti con lo schema DB.
const CATEGORY_COLUMNS = 'id, name, color, team_id, owner_id, created_at, updated_at';
const ALLOWED_SCOPES = ['global', 'personal', 'team'];
const MAX_NAME_LENGTH = 50;

// Verifica se la proprietà è presente direttamente sull'oggetto (evita chiavi ereditate).
function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// Valida il nome categoria: testo non vuoto, senza spazi ai bordi, massimo 50 caratteri.
function validateCategoryName(value) {
  const name = requireNonEmptyTrimmed(value, 'name');
  if (name.length > MAX_NAME_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `name must be at most ${MAX_NAME_LENGTH} characters`
    );
  }
  return name;
}

// Valida il colore opzionale: `null` lo rimuove, altrimenti richiede formato #RRGGBB.
function validateCategoryColor(value) {
  if (value === null) {
    return null;
  }
  return optionalHexColor(value, 'color');
}

// Converte il filtro `include_global` (booleano o stringa 'true'/'false') in boolean.
function parseIncludeGlobal(value) {
  if (value === undefined || value === null || value === '') {
    return false;
  }
  if (value === true || value === 'true') {
    return true;
  }
  if (value === false || value === 'false') {
    return false;
  }
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    "include_global must be 'true' or 'false'"
  );
}

/**
 * Elenca le categorie visibili all'utente in base ai filtri opzionali:
 * - nessun filtro: tutte le categorie accessibili via RLS (globali + personali + team)
 * - `scope`: 'global' | 'personal' | 'team'
 * - `team_id`: filtra per team specifico (incompatibile con scope global/personal)
 * - `include_global`: se true include anche le categorie globali insieme a quelle
 *   personali o di team (utile per popolare i selettori nella UI).
 */
async function listCategories(supabase, userId, filters = {}) {
  const { scope, team_id: teamIdRaw, include_global: includeGlobalRaw } = filters;

  const normalizedScope =
    scope !== undefined && scope !== null && scope !== ''
      ? requireEnum(scope, ALLOWED_SCOPES, 'scope')
      : null;

  const parsedTeamId =
    teamIdRaw !== undefined && teamIdRaw !== null && teamIdRaw !== ''
      ? parsePositiveIntId(teamIdRaw, 'team_id')
      : null;

  const includeGlobal = parseIncludeGlobal(includeGlobalRaw);

  // Impedisce combinazioni contraddittorie tra scope e team_id.
  if (normalizedScope === 'global' && parsedTeamId !== null) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'team_id cannot be used with scope=global'
    );
  }

  if (normalizedScope === 'personal' && parsedTeamId !== null) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'team_id cannot be used with scope=personal'
    );
  }

  // Costruzione della query in base allo scope richiesto.
  let query = supabase.from('categories').select(CATEGORY_COLUMNS);

  if (normalizedScope === 'global') {
    query = query.is('team_id', null).is('owner_id', null);
  } else if (normalizedScope === 'personal') {
    if (includeGlobal) {
      // Personali dell'utente corrente + globali (entrambe con team_id NULL).
      query = query.is('team_id', null).or(`owner_id.eq.${userId},owner_id.is.null`);
    } else {
      query = query.is('team_id', null).eq('owner_id', userId);
    }
  } else if (normalizedScope === 'team') {
    if (parsedTeamId !== null) {
      if (includeGlobal) {
        query = query.or(
          `team_id.eq.${parsedTeamId},and(team_id.is.null,owner_id.is.null)`
        );
      } else {
        query = query.eq('team_id', parsedTeamId);
      }
    } else if (includeGlobal) {
      query = query.or('team_id.not.is.null,and(team_id.is.null,owner_id.is.null)');
    } else {
      query = query.not('team_id', 'is', null);
    }
  } else if (parsedTeamId !== null) {
    if (includeGlobal) {
      query = query.or(
        `team_id.eq.${parsedTeamId},and(team_id.is.null,owner_id.is.null)`
      );
    } else {
      query = query.eq('team_id', parsedTeamId);
    }
  }

  // Ordinamento alfabetico per nome con `id` come spareggio deterministico tra scope diversi.
  const { data, error } = await query
    .order('name', { ascending: true })
    .order('id', { ascending: true });

  if (error) {
    handleSupabaseError(error, 'Failed to list categories');
  }

  return data || [];
}

/**
 * Recupera una singola categoria per ID.
 * Restituisce 404 sia se non esiste sia se la policy RLS ne impedisce la lettura.
 */
async function getCategoryById(supabase, categoryId) {
  const id = parsePositiveIntId(categoryId, 'categoryId');

  const { data, error } = await supabase
    .from('categories')
    .select(CATEGORY_COLUMNS)
    .eq('id', id)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to fetch category');
  }

  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Category not found');
  }

  return data;
}

/**
 * Crea una categoria personale o di team.
 *
 * Sicurezza / invariante DB:
 * - Se `team_id` è valorizzato la categoria è di team (`owner_id = null`).
 * - Altrimenti è personale (`team_id = null`, `owner_id = userId` lato server).
 * - Il valore di `owner_id` inviato dal client non viene mai usato per scrivere sul DB;
 *   valori incoerenti vengono rifiutati con 400.
 * - Un eventuale duplicato case-insensitive nello stesso scope (codice 23505) genera 409.
 */
async function createCategory(supabase, userId, payload) {
  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  const name = validateCategoryName(payload.name);

  let color = null;
  if (hasOwn(payload, 'color') && payload.color !== undefined) {
    color = validateCategoryColor(payload.color);
  }

  const teamId =
    payload.team_id !== undefined && payload.team_id !== null
      ? parsePositiveIntId(payload.team_id, 'team_id')
      : null;

  // Impedisce al client di forzare un owner_id incoerente con lo scope.
  if (hasOwn(payload, 'owner_id') && payload.owner_id !== undefined) {
    if (teamId !== null && payload.owner_id !== null) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'owner_id cannot be set on a team category'
      );
    }
    if (teamId === null && payload.owner_id !== null && payload.owner_id !== userId) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'owner_id cannot be set to another user'
      );
    }
  }

  // `owner_id` viene sempre impostato dal server in base allo scope.
  const record = {
    name,
    color,
    team_id: teamId,
    owner_id: teamId !== null ? null : userId,
  };

  const { data, error } = await supabase
    .from('categories')
    .insert(record)
    .select(CATEGORY_COLUMNS)
    .single();

  if (error) {
    // Violazione indice univoco case-insensitive per scope (`uq_categories_*_name`).
    if (error.code === '23505') {
      throw new AppError(
        409,
        'CONFLICT',
        'A category with this name already exists in this scope'
      );
    }
    handleSupabaseError(error, 'Failed to create category');
  }

  return data;
}

/**
 * Aggiorna `name` e/o `color` di una categoria esistente.
 *
 * Invariante DB (`trg_categories_immutable_scope`): lo scope (`team_id`, `owner_id`)
 * non può mai essere modificato dopo l'inserimento.
 * È possibile passare `color: null` per rimuovere il colore.
 * Se RLS filtra la riga (inesistente o senza permessi di modifica) restituisce 404.
 */
async function updateCategory(supabase, categoryId, payload) {
  const id = parsePositiveIntId(categoryId, 'categoryId');

  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  // Blocca esplicitamente qualsiasi tentativo di cambiare scope.
  if (hasOwn(payload, 'team_id') || hasOwn(payload, 'owner_id')) {
    throw new AppError(
      400,
      'IMMUTABLE_SCOPE',
      'Category scope (team_id, owner_id) cannot be changed'
    );
  }

  const updates = {};

  if (hasOwn(payload, 'name')) {
    updates.name = validateCategoryName(payload.name);
  }

  if (hasOwn(payload, 'color') && payload.color !== undefined) {
    updates.color = validateCategoryColor(payload.color);
  }

  if (Object.keys(updates).length === 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Provide at least one updatable field (name, color)'
    );
  }

  const { data, error } = await supabase
    .from('categories')
    .update(updates)
    .eq('id', id)
    .select(CATEGORY_COLUMNS)
    .maybeSingle();

  if (error) {
    // Violazione indice univoco case-insensitive per scope (`uq_categories_*_name`).
    if (error.code === '23505') {
      throw new AppError(
        409,
        'CONFLICT',
        'A category with this name already exists in this scope'
      );
    }
    handleSupabaseError(error, 'Failed to update category');
  }

  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Category not found');
  }

  return data;
}

/**
 * Elimina una categoria per ID.
 * Usa `.select('id')` per individuare il caso di 0 righe eliminate (inesistente o
 * bloccata da RLS, ad esempio categoria globale o di team senza ruolo admin) e
 * restituire 404.
 */
async function deleteCategory(supabase, categoryId) {
  const id = parsePositiveIntId(categoryId, 'categoryId');

  const { data, error } = await supabase
    .from('categories')
    .delete()
    .eq('id', id)
    .select('id');

  if (error) {
    handleSupabaseError(error, 'Failed to delete category');
  }

  if (!data || data.length === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Category not found');
  }
}

module.exports = {
  listCategories,
  getCategoryById,
  createCategory,
  updateCategory,
  deleteCategory,
};
