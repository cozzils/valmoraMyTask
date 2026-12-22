'use strict';

/**
 * Router Express per le risorse `/api/teams` e `/api/teams/:teamId/members`.
 * Tutte le rotte richiedono autenticazione tramite middleware `requireAuth`.
 * Express 5 inoltra automaticamente le promise rigettate al gestore errori centrale.
 */

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const teamsService = require('../services/teamsService');

const router = express.Router();

// Protegge tutte le rotte di questo router con autenticazione Bearer JWT
router.use(requireAuth);

// --- Rotte principali dei team ---

// GET /api/teams - Elenca tutti i team visibili all'utente autenticato
router.get('/', async (req, res) => {
  const data = await teamsService.listTeams(req.supabase);
  res.json({ data });
});

// POST /api/teams - Crea un nuovo team (il creatore diventa owner tramite trigger DB)
router.post('/', async (req, res) => {
  const data = await teamsService.createTeam(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

// GET /api/teams/:teamId - Recupera i dettagli di un singolo team
router.get('/:teamId', async (req, res) => {
  const data = await teamsService.getTeamById(req.supabase, req.params.teamId);
  res.json({ data });
});

// PATCH /api/teams/:teamId - Aggiorna nome e/o descrizione (solo admin/owner)
router.patch('/:teamId', async (req, res) => {
  const data = await teamsService.updateTeam(req.supabase, req.params.teamId, req.body);
  res.json({ data });
});

// DELETE /api/teams/:teamId - Elimina un team (solo owner)
router.delete('/:teamId', async (req, res) => {
  await teamsService.deleteTeam(req.supabase, req.params.teamId);
  res.status(204).end();
});

// --- Rotte per la gestione dei membri del team ---

// GET /api/teams/:teamId/members - Elenca i membri del team con i dati profilo associati
router.get('/:teamId/members', async (req, res) => {
  const data = await teamsService.listMembers(req.supabase, req.params.teamId);
  res.json({ data });
});

// POST /api/teams/:teamId/members - Aggiunge un membro al team (solo admin/owner)
router.post('/:teamId/members', async (req, res) => {
  const data = await teamsService.addMember(req.supabase, req.params.teamId, req.body);
  res.status(201).json({ data });
});

// PATCH /api/teams/:teamId/members/:userId - Modifica il ruolo di un membro (solo admin/owner)
router.patch('/:teamId/members/:userId', async (req, res) => {
  const data = await teamsService.updateMemberRole(
    req.supabase,
    req.params.teamId,
    req.params.userId,
    req.body
  );
  res.json({ data });
});

// DELETE /api/teams/:teamId/members/:userId - Rimuove un membro (admin/owner oppure auto-rimozione)
router.delete('/:teamId/members/:userId', async (req, res) => {
  await teamsService.removeMember(req.supabase, req.params.teamId, req.params.userId);
  res.status(204).end();
});

module.exports = router;
