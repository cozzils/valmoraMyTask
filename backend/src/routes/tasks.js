'use strict';

/**
 * Route Express per la risorsa `/api/tasks`.
 * Tutti gli endpoint richiedono autenticazione (`requireAuth`) e delegano logica e
 * accesso al database a `tasksService` usando `req.supabase` (rispetto rigoroso delle policy RLS).
 * In Express 5 le promise rifiutate nelle handler `async` vengono passate automaticamente all'error handler.
 */

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');
const { isPlainObject } = require('../utils/validators');
const tasksService = require('../services/tasksService');

const router = express.Router();

// Protegge tutte le route definite sotto `/api/tasks`.
router.use(requireAuth);

// --- CRUD principale sui task ---

// GET /api/tasks -> elenco task visibili con filtri opzionali (scope, team_id, status, priority, search, ecc.).
router.get('/', async (req, res) => {
  const data = await tasksService.listTasks(req.supabase, req.user.id, req.query);
  res.json({ data });
});

// POST /api/tasks -> crea un nuovo task (personale o di team) con eventuali categorie/assegnatari.
router.post('/', async (req, res) => {
  const data = await tasksService.createTask(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

// GET /api/tasks/:taskId -> dettaglio di un singolo task arricchito con categorie e assegnatari.
router.get('/:taskId', async (req, res) => {
  const data = await tasksService.getTaskById(req.supabase, req.params.taskId);
  res.json({ data });
});

// PATCH /api/tasks/:taskId -> aggiornamento parziale; passa `req.user.id` per supportare il passaggio a task personale (`team_id: null`).
router.patch('/:taskId', async (req, res) => {
  const data = await tasksService.updateTask(
    req.supabase,
    req.params.taskId,
    req.body,
    req.user.id
  );
  res.json({ data });
});

// DELETE /api/tasks/:taskId -> elimina il task e risponde 204 No Content.
router.delete('/:taskId', async (req, res) => {
  await tasksService.deleteTask(req.supabase, req.params.taskId);
  res.status(204).send();
});

// --- Relazione task <-> categorie ---

// POST /api/tasks/:taskId/categories -> associa `category_id` al task (201 con task arricchito).
router.post('/:taskId/categories', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }
  const data = await tasksService.addTaskCategory(
    req.supabase,
    req.params.taskId,
    req.body.category_id
  );
  res.status(201).json({ data });
});

// DELETE /api/tasks/:taskId/categories/:categoryId -> rimuove l'associazione con la categoria (204).
router.delete('/:taskId/categories/:categoryId', async (req, res) => {
  await tasksService.removeTaskCategory(
    req.supabase,
    req.params.taskId,
    req.params.categoryId
  );
  res.status(204).send();
});

// --- Relazione task <-> assegnatari ---

// POST /api/tasks/:taskId/assignees -> assegna `user_id` al task (`assigned_by` impostato a `req.user.id`).
router.post('/:taskId/assignees', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }
  const data = await tasksService.addTaskAssignee(
    req.supabase,
    req.params.taskId,
    req.user.id,
    req.body.user_id
  );
  res.status(201).json({ data });
});

// DELETE /api/tasks/:taskId/assignees/:userId -> rimuove l'assegnatario dal task (204).
router.delete('/:taskId/assignees/:userId', async (req, res) => {
  await tasksService.removeTaskAssignee(
    req.supabase,
    req.params.taskId,
    req.params.userId
  );
  res.status(204).send();
});

module.exports = router;
