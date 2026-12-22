'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const teamsService = require('../services/teamsService');

const router = express.Router();

router.use(requireAuth);

router.get('/', async (req, res) => {
  const data = await teamsService.listTeams(req.supabase);
  res.json({ data });
});

router.post('/', async (req, res) => {
  const data = await teamsService.createTeam(req.supabase, req.user.id, req.body);
  res.status(201).json({ data });
});

router.get('/:teamId', async (req, res) => {
  const data = await teamsService.getTeamById(req.supabase, req.params.teamId);
  res.json({ data });
});

router.patch('/:teamId', async (req, res) => {
  const data = await teamsService.updateTeam(req.supabase, req.params.teamId, req.body);
  res.json({ data });
});

router.delete('/:teamId', async (req, res) => {
  await teamsService.deleteTeam(req.supabase, req.params.teamId);
  res.status(204).end();
});

router.get('/:teamId/members', async (req, res) => {
  const data = await teamsService.listMembers(req.supabase, req.params.teamId);
  res.json({ data });
});

router.post('/:teamId/members', async (req, res) => {
  const data = await teamsService.addMember(req.supabase, req.params.teamId, req.body);
  res.status(201).json({ data });
});

router.patch('/:teamId/members/:userId', async (req, res) => {
  const data = await teamsService.updateMemberRole(
    req.supabase,
    req.params.teamId,
    req.params.userId,
    req.body
  );
  res.json({ data });
});

router.delete('/:teamId/members/:userId', async (req, res) => {
  await teamsService.removeMember(req.supabase, req.params.teamId, req.params.userId);
  res.status(204).end();
});

module.exports = router;
