// Le relazioni in modifica hanno endpoint separati. Il backend rimane fonte di verità.
export async function saveTask(api, existing, body, categoryIds, assigneeIds) {
  if(!existing) return api.create({...body,category_ids:categoryIds,assignee_ids:assigneeIds});
  const patch={...body};
  // Non reinviare team_id se invariato: il backend lo usa per cambiare ownership.
  if((existing.team_id??null)===(patch.team_id??null)) delete patch.team_id;
  const updated=await api.update(existing.id,patch);
  try {
    const currentCategories=new Set((updated.categories||[]).map(c=>c.id));
    const currentAssignees=new Set((updated.assignees||[]).map(a=>a.user_id));
    for(const c of currentCategories) if(!categoryIds.includes(c)) await api.removeCategory(existing.id,c);
    for(const c of categoryIds) if(!currentCategories.has(c)) await api.addCategory(existing.id,c);
    for(const a of currentAssignees) if(!assigneeIds.includes(a)) await api.removeAssignee(existing.id,a);
    for(const a of assigneeIds) if(!currentAssignees.has(a)) await api.addAssignee(existing.id,a);
  } catch(error) {
    // PATCH e relazioni non sono una transazione unica: non nascondere un salvataggio parziale.
    error.partialTaskId=existing.id; throw error;
  }
  return api.get(existing.id);
}
