// Client HTTP: non contiene logica di autenticazione server o accesso a Supabase.
export class ApiError extends Error {
  constructor(message, status = 0, code = 'NETWORK_ERROR', details) {
    super(message); this.name = 'ApiError'; this.status = status; this.code = code; this.details = details;
  }
}
const SESSION_KEY = 'valmora.session';
const cleanSession = s => s?.access_token && s?.refresh_token ? {access_token:s.access_token,refresh_token:s.refresh_token} : null;
export function createClient({baseUrl, fetchImpl=globalThis.fetch, storage=globalThis.sessionStorage, onUnauthorized=()=>{}}) {
  const root = String(baseUrl || 'http://localhost:3000').replace(/\/+$/, '');
  let session = null, refreshPromise = null, epoch = 0;
  try { session = cleanSession(JSON.parse(storage?.getItem(SESSION_KEY) || 'null')); } catch { /* sessione non valida */ }
  function persist(value) { session=cleanSession(value); try { if(session) storage?.setItem(SESSION_KEY,JSON.stringify(session)); else storage?.removeItem(SESSION_KEY); } catch { /* fallback in memoria */ } }
  function setSession(value) { epoch++; refreshPromise=null; persist(value); }
  function clearSession() { setSession(null); }
  async function send(path, {method='GET',query,body,accessToken}={}) {
    const url=new URL(root+path);
    for (const [k,v] of Object.entries(query||{})) if(v!==undefined&&v!==null&&v!=='') url.searchParams.set(k,String(v));
    const headers={Accept:'application/json'};
    if(body!==undefined) headers['Content-Type']='application/json';
    if(accessToken) headers.Authorization=`Bearer ${accessToken}`;
    let res;
    try { res=await fetchImpl(url.toString(),{method,headers,credentials:'include',...(body!==undefined?{body:JSON.stringify(body)}:{})}); }
    catch { throw new ApiError('Impossibile raggiungere il backend. Verifica server, URL e CORS.'); }
    if(res.status===204) return null;
    let payload;
    try { payload=await res.json(); } catch { throw new ApiError(`Risposta non valida dal server (HTTP ${res.status}).`,res.status,'INVALID_RESPONSE'); }
    if(!res.ok) throw new ApiError(payload?.error?.message||`Errore HTTP ${res.status}`,res.status,payload?.error?.code||'HTTP_ERROR',payload?.error?.details);
    return Object.prototype.hasOwnProperty.call(payload,'data') ? payload.data : payload;
  }
  async function refresh() {
    if(refreshPromise) return refreshPromise;
    const startEpoch=epoch, token=session?.refresh_token;
    if(!token) throw new ApiError('Sessione scaduta. Accedi nuovamente.',401,'UNAUTHORIZED');
    let pending;
    pending=(async()=>{
      try {
        const result=await send('/api/auth/refresh',{method:'POST',body:{refresh_token:token}});
        if(startEpoch!==epoch) throw new ApiError('Sessione cambiata.',401,'UNAUTHORIZED');
        if(!cleanSession(result?.session)) throw new ApiError('Sessione non valida.',401,'UNAUTHORIZED');
        persist(result.session); return session.access_token;
      } catch(err) {
        if(startEpoch===epoch) { clearSession(); onUnauthorized(); }
        throw err;
      } finally { if(refreshPromise===pending) refreshPromise=null; }
    })();
    refreshPromise=pending; return pending;
  }
  async function request(path, {auth=true,...options}={}) {
    if(!auth) return send(path,options);
    if(!session) { onUnauthorized(); throw new ApiError('Accedi per continuare.',401,'UNAUTHORIZED'); }
    const original=session.access_token, originalEpoch=epoch;
    try { return await send(path,{...options,accessToken:original}); }
    catch(err) {
      if(err.status!==401) throw err;
      if(epoch!==originalEpoch||!session) throw err;
      // Altre chiamate potrebbero aver già aggiornato il token: niente refresh duplicato.
      const token=session.access_token!==original?session.access_token:await refresh();
      try { return await send(path,{...options,accessToken:token}); }
      catch(retryError) { if(retryError.status===401&&epoch===originalEpoch){clearSession();onUnauthorized();} throw retryError; }
    }
  }
  return {request,setSession,clearSession,hasSession:()=>Boolean(session),baseUrl:root};
}
