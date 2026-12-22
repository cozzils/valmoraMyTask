/**
 * Route per i profili utente montate su `/api/profiles`.
 *
 * Tutti gli endpoint sono protetti da `requireAuth` e interrogano Supabase tramite
 * `req.supabase`, delegando la visibilità dei dati (profilo proprio e colleghi di team)
 * alle policy RLS di `public.profiles`.
 *
 * Nota sull'ordine delle route: `/me` è definita PRIMA di `/:userId` per evitare che
 * la stringa letterale "me" venga interpretata da Express come un parametro UUID.
 */

const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');
const { requireUuid, isPlainObject } = require('../utils/validators');
const profilesService = require('../services/profilesService');

const router = express.Router();

// Protegge tutte le route di questo router con autenticazione Bearer.
router.use(requireAuth);

/**
 * GET /api/profiles
 * Restituisce tutti i profili visibili all'utente autenticato (proprio + compagni di team).
 */
router.get('/', async (req, res) => {
  const data = await profilesService.listVisibleProfiles(req.supabase);
  return res.status(200).json({ data });
});

/**
 * GET /api/profiles/me
 * Restituisce il profilo dell'utente autenticato (`req.user.id`).
 */
router.get('/me', async (req, res) => {
  const data = await profilesService.getProfileById(req.supabase, req.user.id);
  return res.status(200).json({ data });
});

/**
 * PATCH /api/profiles/me
 * Aggiorna solo `full_name` e/o `phone` del proprio profilo.
 * Rifiuta esplicitamente il campo `app_role` con `403 FORBIDDEN` (anche il trigger DB
 * `trg_profiles_protect_app_role` impedisce qualsiasi modifica al ruolo applicativo).
 */
router.patch('/me', async (req, res) => {
  if (!isPlainObject(req.body)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }

  // Blocca esplicitamente tentativi di escalation di privilegio su app_role.
  if (Object.prototype.hasOwnProperty.call(req.body, 'app_role')) {
    throw new AppError(403, 'FORBIDDEN', 'app_role cannot be modified');
  }

  const data = await profilesService.updateMyProfile(req.supabase, req.user.id, req.body);
  return res.status(200).json({ data });
});

/**
 * GET /api/profiles/:userId
 * Valida l'UUID e restituisce il profilo richiesto se visibile tramite RLS (altrimenti 404).
 */
router.get('/:userId', async (req, res) => {
  const userId = requireUuid(req.params.userId, 'userId');
  const data = await profilesService.getProfileById(req.supabase, userId);
  return res.status(200).json({ data });
});

module.exports = router;
