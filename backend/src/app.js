/**
 * Configurazione principale dell'applicazione Express 5.
 * Registra CORS, parsing JSON, endpoint di health check, rotte API e gestione errori.
 * Espone `app` separatamente da `server.js` per poterla importare facilmente nei test.
 */
const express = require('express');
const cors = require('cors');
const { env } = require('./config/env');
const { AppError, notFoundHandler, errorHandler } = require('./middleware/errorHandler');

// Router delle principali risorse dell'applicazione.
const authRoutes = require('./routes/auth');
const profilesRoutes = require('./routes/profiles');
const teamsRoutes = require('./routes/teams');
const categoriesRoutes = require('./routes/categories');
const tasksRoutes = require('./routes/tasks');
const timeLogsRoutes = require('./routes/timeLogs');

const app = express();

// Configura CORS consentendo solo le origini presenti in env.CORS_ORIGINS.
// Le richieste senza header Origin (es. curl, Postman, test automatici) restano permesse.
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || env.CORS_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(
        new AppError(403, 'CORS_ORIGIN_DENIED', `Origin ${origin} is not allowed by CORS`)
      );
    },
    credentials: true,
  })
);

// Converte automaticamente il body JSON delle richieste (limite massimo 1 MB).
app.use(express.json({ limit: '1mb' }));

// Endpoint pubblico per verificare che il server sia attivo e se Supabase è configurato.
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'valmoraMyTask-backend',
    supabaseConfigured: env.supabaseConfigured,
  });
});

// Montaggio delle rotte API per ciascuna risorsa.
app.use('/api/auth', authRoutes);
app.use('/api/profiles', profilesRoutes);
app.use('/api/teams', teamsRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/tasks', tasksRoutes);
app.use('/api/time-logs', timeLogsRoutes);

// In Express 5 non si usa '*' come wildcard: app.use intercetta tutte le rotte non trovate.
app.use(notFoundHandler);
// Middleware finale che trasforma gli errori in risposte JSON coerenti.
app.use(errorHandler);

module.exports = app;
