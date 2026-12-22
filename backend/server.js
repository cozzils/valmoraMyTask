const { env, assertSupabaseEnv } = require('./src/config/env');
const app = require('./src/app');

assertSupabaseEnv();

app.listen(env.PORT, () => {
  console.log(`valmoraMyTask backend listening on port ${env.PORT} (${env.NODE_ENV})`);
});
