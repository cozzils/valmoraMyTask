'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');
const {
  listCategories,
  getCategoryById,
  createCategory,
  updateCategory,
  deleteCategory,
} = require('../services/categoriesService');

const router = express.Router();

router.use(requireAuth);

router.get('/', async (req, res) => {
  const { scope, team_id, include_global } = req.query;

  let includeGlobal = false;
  if (include_global !== undefined) {
    if (include_global === 'true') {
      includeGlobal = true;
    } else if (include_global === 'false') {
      includeGlobal = false;
    } else {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        "include_global must be 'true' or 'false'"
      );
    }
  }

  const data = await listCategories(req.supabase, req.user.id, {
    scope,
    team_id,
    include_global: includeGlobal,
  });

  res.json({ data });
});

router.get('/:categoryId', async (req, res) => {
  const data = await getCategoryById(req.supabase, req.params.categoryId);
  res.json({ data });
});

router.post('/', async (req, res) => {
  const data = await createCategory(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

router.patch('/:categoryId', async (req, res) => {
  const data = await updateCategory(req.supabase, req.params.categoryId, req.body);
  res.json({ data });
});

router.delete('/:categoryId', async (req, res) => {
  await deleteCategory(req.supabase, req.params.categoryId);
  res.status(204).send();
});

module.exports = router;
