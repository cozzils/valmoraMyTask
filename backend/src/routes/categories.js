'use strict';

/**
 * Router Express per le categorie, montato su `/api/categories`.
 * Tutte le rotte richiedono autenticazione (`requireAuth`) e usano il client
 * `req.supabase` legato all'utente corrente per far rispettare le policy RLS.
 * In Express 5 gli errori async rifiutati vengono catturati automaticamente dal
 * middleware globale di gestione errori.
 */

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

// Richiede un token Bearer valido per tutti gli endpoint di questo router.
router.use(requireAuth);

// GET /api/categories — elenco filtrabile per `scope`, `team_id` e `include_global`.
router.get('/', async (req, res) => {
  const { scope, team_id, include_global } = req.query;

  // Converte la stringa query in booleano rifiutando valori diversi da 'true'/'false'.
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

// GET /api/categories/:categoryId — dettaglio di una singola categoria visibile.
router.get('/:categoryId', async (req, res) => {
  const data = await getCategoryById(req.supabase, req.params.categoryId);
  res.json({ data });
});

// POST /api/categories — crea una categoria personale o di team (201 Created).
router.post('/', async (req, res) => {
  const data = await createCategory(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

// PATCH /api/categories/:categoryId — aggiorna `name` e/o `color` (scope immutabile).
router.patch('/:categoryId', async (req, res) => {
  const data = await updateCategory(req.supabase, req.params.categoryId, req.body);
  res.json({ data });
});

// DELETE /api/categories/:categoryId — elimina la categoria (204 No Content).
router.delete('/:categoryId', async (req, res) => {
  await deleteCategory(req.supabase, req.params.categoryId);
  res.status(204).send();
});

module.exports = router;
