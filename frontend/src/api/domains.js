// Contratto: FRONTEND_INTEGRATION.md del backend, senza endpoint inventati.
export function createDomains(client) {
  const r=(path,method='GET',body,query,auth=true)=>client.request(path,{method,body,query,auth});
  const id=v=>encodeURIComponent(String(v));
  const base=(name,pk)=>`/api/${name}${pk===undefined?'':'/'+id(pk)}`;
  const collection=name=>({list:query=>r(base(name),'GET',undefined,query),get:key=>r(base(name,key)),create:body=>r(base(name),'POST',body),update:(key,body)=>r(base(name,key),'PATCH',body),remove:key=>r(base(name,key),'DELETE')});
  const authApi={
    health:()=>r('/health','GET',undefined,undefined,false),
    login:body=>r('/api/auth/login','POST',body,undefined,false),
    register:body=>r('/api/auth/register','POST',body,undefined,false),
    me:()=>r('/api/auth/me'),
    logout:async()=>{try{if(client.hasSession())await r('/api/auth/logout','POST');}finally{client.clearSession();}}
  };
  const profilesApi={list:()=>r('/api/profiles'),get:key=>r(base('profiles',key)),me:()=>r('/api/profiles/me'),updateMe:body=>r('/api/profiles/me','PATCH',body)};
  const teamsApi={...collection('teams'),members:key=>r(base('teams',key)+'/members'),addMember:(key,body)=>r(base('teams',key)+'/members','POST',body),updateMember:(key,user,body)=>r(base('teams',key)+'/members/'+id(user),'PATCH',body),removeMember:(key,user)=>r(base('teams',key)+'/members/'+id(user),'DELETE')};
  const categoriesApi=collection('categories');
  const tasksApi={...collection('tasks'),addCategory:(key,category_id)=>r(base('tasks',key)+'/categories','POST',{category_id}),removeCategory:(key,category)=>r(base('tasks',key)+'/categories/'+id(category),'DELETE'),addAssignee:(key,user_id)=>r(base('tasks',key)+'/assignees','POST',{user_id}),removeAssignee:(key,user)=>r(base('tasks',key)+'/assignees/'+id(user),'DELETE')};
  const timeLogsApi={list:query=>r('/api/time-logs','GET',undefined,query),running:()=>r('/api/time-logs/running'),summary:query=>r('/api/time-logs/summary','GET',undefined,query),start:body=>r('/api/time-logs/start','POST',body),stop:(key,body={})=>r(base('time-logs',key)+'/stop','POST',body),create:body=>r('/api/time-logs','POST',body),update:(key,body)=>r(base('time-logs',key),'PATCH',body),remove:key=>r(base('time-logs',key),'DELETE')};
  return {authApi,profilesApi,teamsApi,categoriesApi,tasksApi,timeLogsApi};
}
