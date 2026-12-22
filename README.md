# valmoraMyTask

Gestione task di squadra: API Express + Supabase (`backend/`) e interfaccia web Vite (`frontend/`).

## Struttura

- `backend/` — API REST su `http://localhost:3000`
- `frontend/` — interfaccia web su `http://localhost:5173`
- `scripts/dev.js` — avvia backend e frontend insieme

## Avvio rapido (dalla cartella radice)

```bash
npm run dev
```

Poi apri `http://localhost:5173`. Per fermare tutto: `Ctrl+C`.

## Configurazione

- `backend/.env`: copia da `backend/.env.example` e compila `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (e `SUPABASE_SECRET_KEY` solo se serve).
- `frontend/.env`: `VITE_API_URL=http://localhost:3000` (vedi `frontend/.env.example`).

## Test e build

```bash
npm test        # test backend + frontend
npm run build   # build di produzione del frontend in frontend/dist
```

I comandi si possono eseguire anche nelle singole cartelle (`backend/npm test`, `frontend/npm run dev`).
