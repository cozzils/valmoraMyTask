/**
 * Route REST per la gestione dei time log, montate sotto `/api/time-logs`.
 *
 * Tutte le route richiedono autenticazione (`requireAuth`), che popola `req.user`
 * e `req.supabase` (client scoped sull'utente per far applicare le policy RLS).
 * In Express 5 le promise rifiutate dagli handler `async` vengono inoltrate
 * automaticamente al middleware `errorHandler`.
 */
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const timeLogsService = require('../services/timeLogsService');

const router = express.Router();

// Protegge tutte le route di questo router con autenticazione Bearer JWT
router.use(requireAuth);

// GET /api/time-logs — Elenca i time log visibili con filtri e paginazione
router.get('/', async (req, res) => {
  const data = await timeLogsService.listTimeLogs(req.supabase, req.query);
  res.json({ data });
});

// Le route statiche (`/running`, `/summary`, `/start`) vanno dichiarate PRIMA
// di quelle parametriche (`/:logId`) per evitare che vengano interpretate come ID.

// GET /api/time-logs/running — Restituisce il timer attivo dell'utente corrente (o null)
router.get('/running', async (req, res) => {
  const data = await timeLogsService.getRunningTimer(req.supabase, req.user.id);
  res.json({ data });
});

// GET /api/time-logs/summary — Restituisce totali aggregati per task e per giorno
router.get('/summary', async (req, res) => {
  const data = await timeLogsService.getSummary(req.supabase, req.query);
  res.json({ data });
});

// POST /api/time-logs/start — Avvia un nuovo timer attivo (massimo uno per utente)
router.post('/start', async (req, res) => {
  const data = await timeLogsService.startTimer(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

// POST /api/time-logs/:logId/stop — Ferma un timer attivo e calcola la durata via trigger DB
router.post('/:logId/stop', async (req, res) => {
  const data = await timeLogsService.stopTimer(
    req.supabase,
    req.user.id,
    req.params.logId,
    req.body
  );
  res.json({ data });
});

// POST /api/time-logs — Crea un time log concluso (intervallo start/end o durata manuale)
router.post('/', async (req, res) => {
  const data = await timeLogsService.createTimeLog(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

// PATCH /api/time-logs/:logId — Aggiorna nota o campi coerenti con il tipo di time log
router.patch('/:logId', async (req, res) => {
  const data = await timeLogsService.updateTimeLog(
    req.supabase,
    req.user.id,
    req.params.logId,
    req.body
  );
  res.json({ data });
});

// DELETE /api/time-logs/:logId — Elimina un time log dell'utente corrente (risposta 204)
router.delete('/:logId', async (req, res) => {
  await timeLogsService.deleteTimeLog(req.supabase, req.user.id, req.params.logId);
  res.status(204).end();
});

module.exports = router;
