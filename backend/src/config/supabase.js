const { createClient } = require('@supabase/supabase-js');
const { env } = require('./env');
const { AppError } = require('../middleware/errorHandler');

const BASE_CLIENT_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
  },
};

function ensurePublicConfig() {
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
    throw new AppError(
      500,
      'SUPABASE_CONFIG_MISSING',
      'SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are not configured'
    );
  }
}

function createPublicClient() {
  ensurePublicConfig();
  return createClient(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY, BASE_CLIENT_OPTIONS);
}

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
