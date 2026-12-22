const express = require('express');
const { requireAuth } = require('../middleware/auth');
const timeLogsService = require('../services/timeLogsService');

const router = express.Router();

router.use(requireAuth);

router.get('/', async (req, res) => {
  const data = await timeLogsService.listTimeLogs(req.supabase, req.query);
  res.json({ data });
});

router.get('/running', async (req, res) => {
  const data = await timeLogsService.getRunningTimer(req.supabase, req.user.id);
  res.json({ data });
});

router.get('/summary', async (req, res) => {
  const data = await timeLogsService.getSummary(req.supabase, req.query);
  res.json({ data });
});

router.post('/start', async (req, res) => {
  const data = await timeLogsService.startTimer(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

router.post('/:logId/stop', async (req, res) => {
  const data = await timeLogsService.stopTimer(
    req.supabase,
    req.user.id,
    req.params.logId,
    req.body
  );
  res.json({ data });
});

router.post('/', async (req, res) => {
  const data = await timeLogsService.createTimeLog(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

router.patch('/:logId', async (req, res) => {
  const data = await timeLogsService.updateTimeLog(
    req.supabase,
    req.user.id,
    req.params.logId,
    req.body
  );
  res.json({ data });
});

router.delete('/:logId', async (req, res) => {
  await timeLogsService.deleteTimeLog(req.supabase, req.user.id, req.params.logId);
  res.status(204).end();
});

module.exports = router;
