'use strict';

/**
 * Service per la gestione dei team e dei relativi membri.
 *
 * Tutte le query ricevono il client Supabase autenticato dell'utente (`req.supabase`),
 * in modo che le policy RLS (Row Level Security) di Postgres vengano applicate
 * automaticamente a ogni operazione.
 */

const { AppError, handleSupabaseError } = require('../middleware/errorHandler');
const {
  parsePositiveIntId,
  requireUuid,
  requireNonEmptyTrimmed,
  optionalTrimmed,
  requireEnum,
  pickDefined,
  isPlainObject,
} = require('../utils/validators');

// Ruoli consentiti nella tabella public.team_members (coerenti con il vincolo CHECK del DB)
const TEAM_ROLES = ['owner', 'admin', 'member'];
// Colonne esplicite selezionate dalle tabelle per evitare over-fetching
const TEAM_SELECT = 'id, name, description, created_by, created_at, updated_at';
const MEMBER_SELECT = 'team_id, user_id, role, joined_at';
const PROFILE_SELECT = 'user_id, full_name, email, phone';

/**
 * Verifica che il payload in ingresso sia un oggetto JSON semplice (non array, null o primitivo).
 */
function assertObjectPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }
}

// --- Operazioni CRUD sui team ---

/**
 * Restituisce tutti i team visibili all'utente autenticato tramite RLS
 * (membri del team oppure creatore), ordinati dal più recente al meno recente.
 */
async function listTeams(supabase) {
  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_SELECT)
    .order('created_at', { ascending: false });

  if (error) {
    handleSupabaseError(error, 'Failed to list teams');
  }

  return data || [];
}

/**
 * Recupera un singolo team per ID.
 * Se il team non esiste o l'utente non ha visibilità per via della RLS, lancia 404.
 */
async function getTeamById(supabase, teamId) {
  const id = parsePositiveIntId(teamId, 'teamId');

  const { data, error } = await supabase
    .from('teams')
    .select(TEAM_SELECT)
    .eq('id', id)
    .maybeSingle();

  if (error) {
    handleSupabaseError(error, 'Failed to fetch team');
  }

  if (!data) {
    throw new AppError(404, 'NOT_FOUND', 'Team not found');
  }

  return data;
}

/**
 * Crea un nuovo team impostando `created_by` lato server con l'ID dell'utente autenticato.
 * Non ci si fida mai di un eventuale `created_by` inviato dal client.
 * Un trigger DB (`trg_teams_add_creator_owner`) aggiunge automaticamente il creatore
 * in `team_members` con ruolo 'owner' subito dopo l'inserimento.
 */
async function createTeam(supabase, userId, payload) {
  assertObjectPayload(payload);

  const creatorId = requireUuid(userId, 'userId');
  const name = requireNonEmptyTrimmed(payload.name, 'name', 100);
  const description =
    payload.description === undefined
      ? null
      : optionalTrimmed(payload.description, 'description');

  // Non accettare mai created_by dal client; il trigger DB aggiunge il creatore come 'owner'.
  const { data, error } = await supabase
    .from('teams')
    .insert({
      name,
      description: description ?? null,
      created_by: creatorId,
    })
    .select(TEAM_SELECT)
    .single();

  if (error) {
    handleSupabaseError(error, 'Failed to create team');
  }

  return data;
}

/**
 * Aggiorna nome e/o descrizione di un team esistente (campi consentiti tramite allowlist).
 * Rifiuta patch vuote con errore 400. Richiede permesso admin tramite RLS (`is_team_admin`).
 */
async function updateTeam(supabase, teamId, payload) {
  const id = parsePositiveIntId(teamId, 'teamId');
  assertObjectPayload(payload);

  // Consente solo l'aggiornamento di name e description (evita mass assignment)
  const allowed = pickDefined(payload, ['name', 'description']);
  if (Object.keys(allowed).length === 0) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'At least one updatable field (name, description) is required'
    );
  }

  const patch = {};
  if (allowed.name !== undefined) {
    patch.name = requireNonEmptyTrimmed(allowed.name, 'name', 100);
  }
  if (allowed.description !== undefined) {
    const desc = optionalTrimmed(allowed.description, 'description');
    patch.description = desc === undefined ? null : desc;
  }

  const { data, error } = await supabase
    .from('teams')
    .update(patch)
    .eq('id', id)
    .select(TEAM_SELECT);

  if (error) {
    handleSupabaseError(error, 'Failed to update team');
  }

  if (!data || data.length === 0) {
    // La RLS restituisce silenziosamente 0 righe se il chiamante non è admin:
    // verifica se il team è comunque visibile per distinguere 403 da 404.
    const { data: existing, error: checkError } = await supabase
      .from('teams')
      .select('id')
      .eq('id', id)
      .maybeSingle();

    if (checkError) {
      handleSupabaseError(checkError, 'Failed to verify team');
    }

    if (existing) {
      throw new AppError(403, 'FORBIDDEN', 'Only team admins can update this team');
    }

    throw new AppError(404, 'NOT_FOUND', 'Team not found');
  }

  return data[0];
}

/**
 * Elimina un team. La policy RLS `teams_delete` consente l'operazione solo al proprietario (`is_team_owner`).
 */
async function deleteTeam(supabase, teamId) {
  const id = parsePositiveIntId(teamId, 'teamId');

  const { data, error } = await supabase
    .from('teams')
    .delete()
    .eq('id', id)
    .select('id');

  if (error) {
    handleSupabaseError(error, 'Failed to delete team');
  }

  if (!data || data.length === 0) {
    // Distingue tra team inesistente/non visibile (404) e team visibile bloccato dalla RLS owner (403).
    const { data: existing, error: checkError } = await supabase
      .from('teams')
      .select('id')
      .eq('id', id)
      .maybeSingle();

    if (checkError) {
      handleSupabaseError(checkError, 'Failed to verify team');
    }

    if (existing) {
      throw new AppError(403, 'FORBIDDEN', 'Only team owners can delete this team');
    }

    throw new AppError(404, 'NOT_FOUND', 'Team not found');
  }
}

// --- Gestione dei membri del team ---

/**
 * Elenca i membri di un team ordinati per data di ingresso (`joined_at` crescente),
 * arricchendo ogni riga con i dati del profilo (`full_name`, `email`, `phone`).
 */
async function listMembers(supabase, teamId) {
  const id = parsePositiveIntId(teamId, 'teamId');

  // Verifica che il team esista e che il chiamante abbia accesso in lettura.
  await getTeamById(supabase, id);

  const { data: members, error } = await supabase
    .from('team_members')
    .select(MEMBER_SELECT)
    .eq('team_id', id)
    .order('joined_at', { ascending: true });

  if (error) {
    handleSupabaseError(error, 'Failed to list team members');
  }

  if (!members || members.length === 0) {
    return [];
  }

  // Non esiste una FK diretta tra team_members.user_id e profiles.user_id (entrambe puntano ad auth.users),
  // quindi non è possibile usare l'embedding PostgREST: si recuperano i profili con una query separata
  // e si uniscono i dati in JavaScript.
  const userIds = [...new Set(members.map((member) => member.user_id))];
  const { data: profiles, error: profilesError } = await supabase
    .from('profiles')
    .select(PROFILE_SELECT)
    .in('user_id', userIds);

  if (profilesError) {
    handleSupabaseError(profilesError, 'Failed to load member profiles');
  }

  const profileMap = new Map((profiles || []).map((profile) => [profile.user_id, profile]));

  return members.map((member) => {
    const profile = profileMap.get(member.user_id) || null;
    return {
      team_id: member.team_id,
      user_id: member.user_id,
      role: member.role,
      joined_at: member.joined_at,
      full_name: profile ? profile.full_name : null,
      email: profile ? profile.email : null,
      phone: profile ? profile.phone : null,
    };
  });
}

/**
 * Aggiunge un utente a un team con il ruolo specificato (predefinito: 'member').
 * La policy RLS di INSERT richiede che il chiamante sia admin o owner del team (`is_team_admin`).
 */
async function addMember(supabase, teamId, payload) {
  const id = parsePositiveIntId(teamId, 'teamId');
  assertObjectPayload(payload);

  const memberUserId = requireUuid(payload.user_id, 'user_id');
  const role =
    payload.role === undefined ? 'member' : requireEnum(payload.role, TEAM_ROLES, 'role');

  const { data, error } = await supabase
    .from('team_members')
    .insert({
      team_id: id,
      user_id: memberUserId,
      role,
    })
    .select(MEMBER_SELECT)
    .single();

  if (error) {
    handleSupabaseError(error, 'Failed to add team member');
  }

  return data;
}

/**
 * Aggiorna il ruolo di un membro esistente del team.
 * Richiede ruolo admin/owner tramite RLS (`is_team_admin`). Se la RLS blocca l'aggiornamento
 * restituisce 0 righe: un controllo successivo distingue 403 (non autorizzato) da 404 (membro assente).
 */
async function updateMemberRole(supabase, teamId, userId, payload) {
  const id = parsePositiveIntId(teamId, 'teamId');
  const memberUserId = requireUuid(userId, 'userId');
  assertObjectPayload(payload);

  const role = requireEnum(payload.role, TEAM_ROLES, 'role');

  const { data, error } = await supabase
    .from('team_members')
    .update({ role })
    .eq('team_id', id)
    .eq('user_id', memberUserId)
    .select(MEMBER_SELECT);

  if (error) {
    handleSupabaseError(error, 'Failed to update team member role');
  }

  if (!data || data.length === 0) {
    const { data: existing, error: checkError } = await supabase
      .from('team_members')
      .select('team_id')
      .eq('team_id', id)
      .eq('user_id', memberUserId)
      .maybeSingle();

    if (checkError) {
      handleSupabaseError(checkError, 'Failed to verify team member');
    }

    if (existing) {
      throw new AppError(403, 'FORBIDDEN', 'Only team admins can update member roles');
    }

    throw new AppError(404, 'NOT_FOUND', 'Team member not found');
  }

  return data[0];
}

/**
 * Rimuove un membro dal team.
 * La policy RLS consente la rimozione agli admin/owner oppure all'utente stesso (auto-rimozione).
 * Un trigger DB (`trg_team_members_cleanup_assignments`) elimina automaticamente le assegnazioni
 * dell'utente rimosso sui task appartenenti a questo team.
 */
async function removeMember(supabase, teamId, userId) {
  const id = parsePositiveIntId(teamId, 'teamId');
  const memberUserId = requireUuid(userId, 'userId');

  const { data, error } = await supabase
    .from('team_members')
    .delete()
    .eq('team_id', id)
    .eq('user_id', memberUserId)
    .select('team_id');

  if (error) {
    handleSupabaseError(error, 'Failed to remove team member');
  }

  if (!data || data.length === 0) {
    const { data: existing, error: checkError } = await supabase
      .from('team_members')
      .select('team_id')
      .eq('team_id', id)
      .eq('user_id', memberUserId)
      .maybeSingle();

    if (checkError) {
      handleSupabaseError(checkError, 'Failed to verify team member');
    }

    if (existing) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to remove this member');
    }

    throw new AppError(404, 'NOT_FOUND', 'Team member not found');
  }
}

module.exports = {
  TEAM_ROLES,
  listTeams,
  getTeamById,
  createTeam,
  updateTeam,
  deleteTeam,
  listMembers,
  addMember,
  updateMemberRole,
  removeMember,
};
