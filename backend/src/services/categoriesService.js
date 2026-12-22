'use strict';

const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  parsePositiveIntId,
  requireNonEmptyTrimmed,
  optionalHexColor,
  requireEnum,
  isPlainObject,
} = require('../utils/validators');

const CATEGORY_COLUMNS = 'id, name, color, team_id, owner_id, created_at, updated_at';
const ALLOWED_SCOPES = ['global', 'personal', 'team'];
const MAX_NAME_LENGTH = 50;

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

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

function validateCategoryColor(value) {
  if (value === null) {
    return null;
  }
  return optionalHexColor(value, 'color');
}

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

  let query = supabase.from('categories').select(CATEGORY_COLUMNS);

  if (normalizedScope === 'global') {
    query = query.is('team_id', null).is('owner_id', null);
  } else if (normalizedScope === 'personal') {
    if (includeGlobal) {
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

  const { data, error } = await query
    .order('name', { ascending: true })
    .order('id', { ascending: true });

  if (error) {
    handleSupabaseError(error, 'Failed to list categories');
  }

  return data || [];
}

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

async function updateCategory(supabase, categoryId, payload) {
  const id = parsePositiveIntId(categoryId, 'categoryId');

  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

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
