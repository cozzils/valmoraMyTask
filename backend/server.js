/**
 * Punto di ingresso del server backend di valmoraMyTask.
 * Carica le variabili d'ambiente, verifica la configurazione Supabase e avvia Express.
 */
const { env, assertSupabaseEnv } = require('./src/config/env');
const app = require('./src/app');

// Controlla che SUPABASE_URL e SUPABASE_PUBLISHABLE_KEY siano presenti (emette un avviso se mancano).
assertSupabaseEnv();

// Avvia l'ascolto HTTP sulla porta configurata (default 3000).
app.listen(env.PORT, () => {
  console.log(`valmoraMyTask backend listening on port ${env.PORT} (${env.NODE_ENV})`);
});
