# Prompt integrazione Backend → Frontend (`valmoraMyTask`)

Usa questo documento come prompt (o riferimento) per collegare il frontend alle API REST del backend **valmoraMyTask** (Express 5 + Supabase con RLS).

---

## 1. Configurazione e convenzioni

- **Base URL**: configurabile tramite variabile d'ambiente del frontend (es. `VITE_API_URL=http://localhost:3000`). Il backend accetta CORS da `http://localhost:5173` (con `credentials: true`; configurabile tramite `CORS_ORIGIN` nel `.env` del backend).
- **Health check pubblico**: `GET /health` → `{ status: "ok", service: "valmoraMyTask-backend", supabaseConfigured: boolean }`.
- **Autenticazione**: su **tutte** le rotte protette invia `Authorization: Bearer <access_token>` (ottenuto da `session.access_token` di login/register/refresh).
- **Header JSON**: invia `Content-Type: application/json` sulle richieste con body.
- **Formato risposte**:
  - Successo singolo / lista: `{ data: ... }` (`200` o `201`).
  - Delete e logout: `204 No Content` (nessun body JSON da parsare!).
  - Errori: `{ error: { code, message, details? } }` (es. `VALIDATION_ERROR` 400, `IMMUTABLE_SCOPE` 400, `TIMER_NOT_RUNNING` 400, `UNAUTHORIZED` 401, `FORBIDDEN` 403, `NOT_FOUND` 404, `CONFLICT` / `TIMER_ALREADY_RUNNING` 409).
- **Refresh automatico del token**: se una chiamata protetta risponde `401`, prova una sola volta `POST /api/auth/refresh` con `session.refresh_token`, aggiorna i token salvati e ripeti la richiesta originale; se il refresh fallisce, pulisci la sessione e rimanda al login.

---

## 2. Architettura consigliata nel frontend

Crea un client API centralizzato (es. `src/api/client.js` o `.ts`) che gestisce:
- base URL, header JSON e `Authorization: Bearer`
- parsing JSON sicuro (gestendo `204 No Content`)
- classe errore tipizzata leggendo `error.code` e `error.message`
- refresh token su `401` (con promise condivisa per evitare refresh paralleli)

Poi crea un modulo API per dominio:
- `authApi`
- `profilesApi`
- `teamsApi`
- `categoriesApi`
- `tasksApi`
- `timeLogsApi`

Collega le chiamate alle viste/state esistenti gestendo stati di loading, errore (messaggi leggibili) e stato vuoto. Adatta la struttura alla convenzione già presente nel repo frontend senza aggiungere dipendenze superflue.

---

## 3. Mappa completa degli endpoint

### Auth (`/api/auth`)
- `POST /api/auth/register` — body `{ email, password (min 8 caratteri), full_name? }` → `201 { data: { user, session } }`. Nota: `session` può essere `null` se è richiesta conferma email (gestisci il messaggio di verifica email). Non inviare `app_role`.
- `POST /api/auth/login` — body `{ email, password }` → `200 { data: { user, session } }`.
- `POST /api/auth/refresh` — body `{ refresh_token }` → `200 { data: { user, session } }`.
- `POST /api/auth/logout` *(auth)* → `204`. Pulisci sempre la sessione lato client anche in caso di errore di rete.
- `GET /api/auth/me` *(auth)* → `200 { data: { user, profile } }` (`profile` può essere `null`).

### Profili (`/api/profiles`, tutto *auth*)
- `GET /api/profiles` → `200 { data: Profile[] }` (utente corrente + colleghi dei team condivisi).
- `GET /api/profiles/me` → `200 { data: Profile }`.
- `PATCH /api/profiles/me` — body `{ full_name?, phone? }` → `200 { data: Profile }`. Non inviare `app_role` (il backend risponde `403`). `phone`: 5–15 cifre, caratteri ammessi `+0-9() .-`.
- `GET /api/profiles/:userId` (`userId` UUID) → `200 { data: Profile }`.

### Team e Membri (`/api/teams`, tutto *auth*)
- `GET /api/teams` → `200 { data: Team[] }`.
- `POST /api/teams` — body `{ name (max 100), description? }` → `201 { data: Team }` (il creatore diventa automaticamente `owner`).
- `GET /api/teams/:teamId` → `200 { data: Team }`.
- `PATCH /api/teams/:teamId` — body `{ name?, description? }` → `200 { data: Team }` (richiede ruolo `owner`/`admin`).
- `DELETE /api/teams/:teamId` → `204` (richiede ruolo `owner`).
- `GET /api/teams/:teamId/members` → `200 { data: Array<{ team_id, user_id, role, joined_at, full_name, email, phone }> }`.
- `POST /api/teams/:teamId/members` — body `{ user_id (UUID), role?: 'owner' | 'admin' | 'member' }` → `201 { data: Member }` (richiede `owner`/`admin`).
- `PATCH /api/teams/:teamId/members/:userId` — body `{ role }` → `200 { data: Member }` (richiede `owner`/`admin`).
- `DELETE /api/teams/:teamId/members/:userId` → `204` (`owner`/`admin` o uscita volontaria dell'utente stesso).

### Categorie (`/api/categories`, tutto *auth*)
- `GET /api/categories` — query opzionali: `scope=global|personal|team`, `team_id`, `include_global=true|false` → `200 { data: Category[] }`.
  - Tip per form task: per un task personale usa `scope=personal&include_global=true`; per un task di team usa `scope=team&team_id=<id>&include_global=true`.
- `GET /api/categories/:categoryId` → `200 { data: Category }`.
- `POST /api/categories` — body `{ name (max 50), color?: '#RRGGBB' | null, team_id? }` → `201 { data: Category }`. Se `team_id` è omesso/`null` la categoria è personale; se presente è di team. Non inviare `owner_id`.
- `PATCH /api/categories/:categoryId` — body `{ name?, color? }` → `200 { data: Category }`. Non inviare `team_id`/`owner_id` (sono immutabili → `400 IMMUTABLE_SCOPE`). Le categorie globali non sono modificabili.
- `DELETE /api/categories/:categoryId` → `204` (personali: solo owner; team: solo `owner`/`admin`).

### Task, Tag e Assegnatari (`/api/tasks`, tutto *auth*)
- `GET /api/tasks` — query opzionali: `scope=personal|team`, `team_id`, `status=todo|in_progress|done`, `priority=low|medium|high`, `category_id`, `assignee_id`, `due_before=YYYY-MM-DD`, `due_after=YYYY-MM-DD`, `search`, `limit` (default 50, max 200), `offset` (default 0) → `200 { data: Task[] }`. Ogni task include già `categories: Array<{ id, name, color, team_id, owner_id }>` e `assignees: Array<{ user_id, assigned_by, assigned_at, full_name, email, phone }>`.
- `POST /api/tasks` — body `{ title (max 150), description?, status?, priority?, due_date?: 'YYYY-MM-DD' | null, team_id?: number | null, category_ids?: number[], assignee_ids?: string[] }` → `201 { data: Task }`. (Personale se `team_id` omesso/`null`, altrimenti di team.)
- `GET /api/tasks/:taskId` → `200 { data: Task }`.
- `PATCH /api/tasks/:taskId` — body `{ title?, description?, status?, priority?, due_date?, team_id? }` → `200 { data: Task }`. **Non inviare `completed_at`** (viene gestito dal trigger DB in base a `status`). Spostare un task tra personale e team rimuove automaticamente eventuali categorie/assegnatari incompatibili: dopo il `PATCH`, aggiorna lo stato locale con il task restituito.
- `DELETE /api/tasks/:taskId` → `204`.
- `POST /api/tasks/:taskId/categories` — body `{ category_id }` → `201 { data: Task }`.
- `DELETE /api/tasks/:taskId/categories/:categoryId` → `204`.
- `POST /api/tasks/:taskId/assignees` — body `{ user_id }` → `201 { data: { task_id, user_id, assigned_by, assigned_at, full_name, email, phone } }`.
- `DELETE /api/tasks/:taskId/assignees/:userId` → `204`.

### Time Logs (`/api/time-logs`, tutto *auth*)
- `GET /api/time-logs` — query opzionali: `task_id`, `user_id`, `from=YYYY-MM-DD`, `to=YYYY-MM-DD`, `running=true|false`, `limit` (default 100, max 500), `offset` (default 0) → `200 { data: TimeLog[] }`.
- `GET /api/time-logs/running` → `200 { data: TimeLogWithTask | null }` (contiene i dati del task associato in `tasks: { id, title, status, team_id, owner_id }`). Usalo all'avvio app per ripristinare il timer attivo.
- `GET /api/time-logs/summary` — query opzionali: `task_id`, `user_id`, `from`, `to` → `200 { data: { total_seconds, entry_count, running_count, by_task, by_date } }`.
  - `by_task`: `[{ task_id, task_title, total_seconds, entry_count }]`
  - `by_date`: `[{ work_date, total_seconds, entry_count }]`
- `POST /api/time-logs/start` — body `{ task_id, note?, started_at? }` → `201 { data: TimeLog }`. Un solo timer attivo per utente: gestisci `409 TIMER_ALREADY_RUNNING`.
- `POST /api/time-logs/:logId/stop` — body `{ ended_at?, note? }` → `200 { data: TimeLog }` (`duration_seconds` e `work_date` vengono calcolati dal DB in timezone `Europe/Rome`).
- `POST /api/time-logs` — due modalità distinte:
  - Range completato: `{ task_id, started_at, ended_at, note? }` (senza `duration_seconds` né `work_date`).
  - Durata manuale: `{ task_id, duration_seconds (1..604800), work_date?: 'YYYY-MM-DD', note? }` (senza `started_at` né `ended_at`).
  → `201 { data: TimeLog }`.
- `PATCH /api/time-logs/:logId` — body `{ note?, work_date?, duration_seconds?, started_at?, ended_at? }` (non inviare `task_id` o `user_id`) → `200 { data: TimeLog }`.
- `DELETE /api/time-logs/:logId` → `204`.

---

## 4. Controlli finali

- Verifica che nessuna chiave Supabase o segreto finisca nel frontend: il frontend parla solo con il backend tramite `VITE_API_URL`.
- Gestisci in modo esplicito gli errori `403`, `404` e `409` (nome categoria duplicato, timer già avviato, permessi team insufficienti).
- Aggiorna `.env.example` del frontend con `VITE_API_URL=http://localhost:3000`.
