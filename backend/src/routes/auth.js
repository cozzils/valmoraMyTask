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

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const FULL_NAME_MAX_LENGTH = 120;

function requireEmail(value) {
  const email = requireNonEmptyTrimmed(value, 'email').toLowerCase();
  if (!EMAIL_REGEX.test(email)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'email must be a valid email address');
  }
  return email;
}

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

router.post('/register', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  const email = requireEmail(req.body.email);
  const password = requirePassword(req.body.password, { minLength: MIN_PASSWORD_LENGTH });
  const fullName = validateOptionalFullName(req.body.full_name);

  // Never accept app_role or privileged metadata from client registration requests.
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

router.post('/logout', requireAuth, async (req, res) => {
  try {
    await req.supabase.auth.signOut();
  } catch {
    // Gracefully complete logout even if remote sign-out fails for this token
  }

  return res.status(204).send();
});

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
