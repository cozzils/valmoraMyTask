const { createPublicClient, createUserClient } = require('../config/supabase');
const { AppError } = require('./errorHandler');

function extractBearerToken(headerValue) {
  if (typeof headerValue !== 'string') {
    return null;
  }
  const match = headerValue.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1].trim() : null;
}

async function requireAuth(req, res, next) {
  try {
    const token = extractBearerToken(req.headers.authorization);
    if (!token) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Missing or invalid Authorization header'));
    }

    const publicClient = createPublicClient();
    const { data, error } = await publicClient.auth.getUser(token);

    if (error || !data || !data.user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired authentication token'));
    }

    req.user = data.user;
    req.accessToken = token;
    req.supabase = createUserClient(token);
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireAuth };
