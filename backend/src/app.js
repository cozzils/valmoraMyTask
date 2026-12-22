const express = require('express');
const cors = require('cors');
const { env } = require('./config/env');
const { AppError, notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const authRoutes = require('./routes/auth');
const profilesRoutes = require('./routes/profiles');
const teamsRoutes = require('./routes/teams');
const categoriesRoutes = require('./routes/categories');
const tasksRoutes = require('./routes/tasks');
const timeLogsRoutes = require('./routes/timeLogs');

const app = express();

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

app.use(express.json({ limit: '1mb' }));

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'valmoraMyTask-backend',
    supabaseConfigured: env.supabaseConfigured,
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/profiles', profilesRoutes);
app.use('/api/teams', teamsRoutes);
app.use('/api/categories', categoriesRoutes);
app.use('/api/tasks', tasksRoutes);
app.use('/api/time-logs', timeLogsRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
