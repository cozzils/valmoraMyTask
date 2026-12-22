const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');
const { requireUuid, isPlainObject } = require('../utils/validators');
const profilesService = require('../services/profilesService');

const router = express.Router();

router.use(requireAuth);

router.get('/', async (req, res) => {
  const data = await profilesService.listVisibleProfiles(req.supabase);
  return res.status(200).json({ data });
});

router.get('/me', async (req, res) => {
  const data = await profilesService.getProfileById(req.supabase, req.user.id);
  return res.status(200).json({ data });
});

router.patch('/me', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  if (Object.prototype.hasOwnProperty.call(req.body, 'app_role')) {
    throw new AppError(403, 'FORBIDDEN', 'app_role cannot be modified');
  }

  const data = await profilesService.updateMyProfile(req.supabase, req.user.id, req.body);
  return res.status(200).json({ data });
});

router.get('/:userId', async (req, res) => {
  const userId = requireUuid(req.params.userId, 'userId');
  const data = await profilesService.getProfileById(req.supabase, userId);
  return res.status(200).json({ data });
});

module.exports = router;
