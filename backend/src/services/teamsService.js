'use strict';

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

const TEAM_ROLES = ['owner', 'admin', 'member'];
const TEAM_SELECT = 'id, name, description, created_by, created_at, updated_at';
const MEMBER_SELECT = 'team_id, user_id, role, joined_at';
const PROFILE_SELECT = 'user_id, full_name, email, phone';

function assertObjectPayload(payload) {
  if (!isPlainObject(payload)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Request body must be a JSON object');
  }
}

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

async function createTeam(supabase, userId, payload) {
  assertObjectPayload(payload);

  const creatorId = requireUuid(userId, 'userId');
  const name = requireNonEmptyTrimmed(payload.name, 'name', 100);
  const description =
    payload.description === undefined
      ? null
      : optionalTrimmed(payload.description, 'description');

  // Never trust client-supplied created_by; DB trigger adds creator as 'owner'.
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

async function updateTeam(supabase, teamId, payload) {
  const id = parsePositiveIntId(teamId, 'teamId');
  assertObjectPayload(payload);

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
    // Distinguish missing/invisible team (404) from visible team blocked by RLS (403).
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
    // Distinguish missing/invisible team (404) from visible team blocked by owner RLS (403).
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

async function listMembers(supabase, teamId) {
  const id = parsePositiveIntId(teamId, 'teamId');

  // Verify team exists and caller has read access.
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

  // No direct FK from team_members.user_id to profiles.user_id (both reference auth.users),
  // so fetch profiles in a separate query and merge in JS.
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
