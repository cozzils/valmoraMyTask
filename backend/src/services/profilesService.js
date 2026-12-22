const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  requireUuid,
  optionalTrimmed,
  optionalPhone,
  pickDefined,
  isPlainObject,
} = require('../utils/validators');

const PROFILE_COLUMNS = 'user_id, full_name, email, phone, app_role, created_at, updated_at';
const FULL_NAME_MAX_LENGTH = 120;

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

async function updateMyProfile(supabase, userId, payload) {
  const validUserId = requireUuid(userId, 'user_id');

  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  if (Object.prototype.hasOwnProperty.call(payload, 'app_role')) {
    throw new AppError(403, 'FORBIDDEN', 'app_role cannot be modified');
  }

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

  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Profile not found');
  }

  return data;
}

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
