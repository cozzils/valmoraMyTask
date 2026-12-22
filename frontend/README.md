# ValmoraMyTask — Frontend

Frontend HTML, CSS e JavaScript vanilla; Vite serve e compila i file. Il logo rosa/bianco è quello progettato per ValmoraMyTask. Nessuna funzione server, database, chiave Supabase o simulazione del login nel frontend.

## Avvio locale (Windows / macOS / Linux)

1. Avvia il backend Express della repository, seguendo le sue istruzioni e configurando il suo `.env` (mai committarlo). Deve rispondere a `GET http://localhost:3000/health` e avere Supabase configurato.
2. In un secondo terminale, dalla radice del progetto:

```powershell
cd frontend
Copy-Item .env.example .env
npm install
npm run dev
```

Su macOS/Linux sostituisci `Copy-Item` con `cp`. Apri <http://localhost:5173>. Per un URL backend diverso modifica `VITE_API_URL` in `.env`, senza inserire credenziali. Il backend deve consentire l'origine del frontend in `CORS_ORIGIN`. Usa HTTPS in produzione; non esporre segreti nel browser.

## Architettura

- `src/api/client.js`: fetch, Bearer, sessionStorage per token effimeri in questa scheda, gestione 204, errori e refresh condiviso su 401 con un solo retry. Password mai salvata.
- `src/api/domains.js`: moduli auth, profiles, teams, categories, tasks e time logs secondo `backend/FRONTEND_INTEGRATION.md`.
- `src/api/taskRelations.js`: PATCH task e chiamate separate per categorie/assegnatari; eventuale salvataggio parziale segnalato esplicitamente.
- `src/app.js`: rendering, navigazione, moduli, visualizzazione errori, filtri, interazioni e chiamate alle API. L'autorizzazione effettiva resta del backend/RLS. Gli UUID, ruoli e scope sono validati dal server.
- `src/style.css`: stile rosa, bianco e blu notte, layout responsive.

I dati visualizzati provengono dal backend, non da mock o localStorage. Solo la preferenza grafica può essere salvata in localStorage. Il conteggio della vetta è una visualizzazione dei task restituiti; i timer vengono persistiti dal backend e mostrano il tempo trascorso a partire da `started_at`. Il browser non modifica `completed_at` né genera regole di business per Supabase.

## Test

```sh
npm test
npm run build
```

I test unitari utilizzano risposte HTTP simulate per verificare il **client**, non sostituiscono il backend in esecuzione. Per una verifica end-to-end reale occorrono Supabase configurato, credenziali di test autorizzate e backend avviato. Gli aggiornamenti di relazioni del task avvengono tramite più endpoint, non sono transazionali: in caso di errore parziale il frontend mostra un errore e recupera lo stato dal server.
