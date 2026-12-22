'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');
const { isPlainObject } = require('../utils/validators');
const tasksService = require('../services/tasksService');

const router = express.Router();

router.use(requireAuth);

router.get('/', async (req, res) => {
  const data = await tasksService.listTasks(req.supabase, req.user.id, req.query);
  res.json({ data });
});

router.post('/', async (req, res) => {
  const data = await tasksService.createTask(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

router.get('/:taskId', async (req, res) => {
  const data = await tasksService.getTaskById(req.supabase, req.params.taskId);
  res.json({ data });
});

router.patch('/:taskId', async (req, res) => {
  const data = await tasksService.updateTask(
    req.supabase,
    req.params.taskId,
    req.body,
    req.user.id
  );
  res.json({ data });
});

router.delete('/:taskId', async (req, res) => {
  await tasksService.deleteTask(req.supabase, req.params.taskId);
  res.status(204).send();
});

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

router.delete('/:taskId/categories/:categoryId', async (req, res) => {
  await tasksService.removeTaskCategory(
    req.supabase,
    req.params.taskId,
    req.params.categoryId
  );
  res.status(204).send();
});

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

router.delete('/:taskId/assignees/:userId', async (req, res) => {
  await tasksService.removeTaskAssignee(
    req.supabase,
    req.params.taskId,
    req.params.userId
  );
  res.status(204).send();
});

module.exports = router;
