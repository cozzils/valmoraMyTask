'use strict';

// Smoke test end-to-end dell'app Express 5 su porta effimera:
// verifica /health, 404, JSON non valido, CORS, protezione 401 su tutte le rotte private,
// validazione auth, assenza chiave admin e connettività sola lettura verso Supabase.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/app');
const { env } = require('../src/config/env');
const { createPublicClient, getAdminClient } = require('../src/config/supabase');
const { AppError } = require('../src/middleware/errorHandler');

let server;
let baseUrl;

// Avvia il server su porta casuale (0) prima della suite.
before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

// Chiude sempre il server a fine suite per evitare handle aperti.
after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

describe('app smoke tests', () => {
  it('GET /health returns 200 ok with supabaseConfigured', async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body, {
      status: 'ok',
      service: 'valmoraMyTask-backend',
      supabaseConfigured: env.supabaseConfigured,
    });
    assert.equal(env.supabaseConfigured, true);
    assert.equal(env.SUPABASE_SECRET_KEY, '');
  });

  it('returns 404 NOT_FOUND for unknown routes', async () => {
    const res = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error.code, 'NOT_FOUND');
  });

  it('returns 400 INVALID_JSON on malformed JSON body', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email":',
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error.code, 'INVALID_JSON');
  });

  it('denies disallowed CORS origins with 403 CORS_ORIGIN_DENIED', async () => {
    const res = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error.code, 'CORS_ORIGIN_DENIED');
  });

  // Verifica che ogni rotta protetta rifiuti le richieste prive di token Bearer con 401.
  it('returns 401 UNAUTHORIZED on protected endpoints without Bearer token', async () => {
    const uuid = '00000000-0000-0000-0000-000000000000';
    const protectedEndpoints = [
      ['GET', '/api/auth/me'],
      ['POST', '/api/auth/logout'],
      ['GET', '/api/profiles'],
      ['GET', '/api/profiles/me'],
      ['PATCH', '/api/profiles/me'],
      ['GET', `/api/profiles/${uuid}`],
      ['GET', '/api/teams'],
      ['POST', '/api/teams'],
      ['GET', '/api/teams/1'],
      ['PATCH', '/api/teams/1'],
      ['DELETE', '/api/teams/1'],
      ['GET', '/api/teams/1/members'],
      ['POST', '/api/teams/1/members'],
      ['PATCH', `/api/teams/1/members/${uuid}`],
      ['DELETE', `/api/teams/1/members/${uuid}`],
      ['GET', '/api/categories'],
      ['GET', '/api/categories/1'],
      ['POST', '/api/categories'],
      ['PATCH', '/api/categories/1'],
      ['DELETE', '/api/categories/1'],
      ['GET', '/api/tasks'],
      ['POST', '/api/tasks'],
      ['GET', '/api/tasks/1'],
      ['PATCH', '/api/tasks/1'],
      ['DELETE', '/api/tasks/1'],
      ['POST', '/api/tasks/1/categories'],
      ['DELETE', '/api/tasks/1/categories/1'],
      ['POST', '/api/tasks/1/assignees'],
      ['DELETE', `/api/tasks/1/assignees/${uuid}`],
      ['GET', '/api/time-logs'],
      ['GET', '/api/time-logs/running'],
      ['GET', '/api/time-logs/summary'],
      ['POST', '/api/time-logs/start'],
      ['POST', '/api/time-logs/1/stop'],
      ['POST', '/api/time-logs'],
      ['PATCH', '/api/time-logs/1'],
      ['DELETE', '/api/time-logs/1'],
    ];

    for (const [method, path] of protectedEndpoints) {
      const res = await fetch(`${baseUrl}${path}`, { method });
      assert.equal(res.status, 401, `Expected 401 for ${method} ${path}, got ${res.status}`);
      const body = await res.json();
      assert.equal(body.error.code, 'UNAUTHORIZED', `Expected UNAUTHORIZED for ${method} ${path}`);
    }
  });

  it('rejects malformed Authorization headers with 401 UNAUTHORIZED', async () => {
    for (const header of ['Basic dXNlcjpwYXNz', 'Bearer ', 'Token abc']) {
      const res = await fetch(`${baseUrl}/api/profiles/me`, {
        headers: { Authorization: header },
      });
      assert.equal(res.status, 401);
      const body = await res.json();
      assert.equal(body.error.code, 'UNAUTHORIZED');
    }
  });

  it('validates auth payloads before calling Supabase', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bad-email', password: 'short' }),
    });
    assert.equal(regRes.status, 400);
    assert.equal((await regRes.json()).error.code, 'VALIDATION_ERROR');

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com' }),
    });
    assert.equal(loginRes.status, 400);
    assert.equal((await loginRes.json()).error.code, 'VALIDATION_ERROR');

    const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: '   ' }),
    });
    assert.equal(refreshRes.status, 400);
    assert.equal((await refreshRes.json()).error.code, 'VALIDATION_ERROR');
  });

  // Controllo di sicurezza: senza SUPABASE_SECRET_KEY il client admin non deve mai inizializzarsi.
  it('getAdminClient throws ADMIN_KEY_MISSING when SUPABASE_SECRET_KEY is blank', () => {
    assert.throws(() => getAdminClient(), (err) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 500);
      assert.equal(err.code, 'ADMIN_KEY_MISSING');
      return true;
    });
  });

  // Test di sola lettura (nessuna mutazione nel DB): verifica che anon non possa leggere profiles.
  it('Supabase public client connects cleanly and anon cannot read protected profiles', async () => {
    const client = createPublicClient();
    const { data, error } = await client.from('profiles').select('user_id').limit(1);

    if (error) {
      // Un errore di permessi o RLS è atteso per il ruolo anon; fallisce su errori di rete/configurazione.
      assert.ok(
        ['42501', 'PGRST301', 'PGRST302'].includes(error.code) || /permission|JWT|unauthorized/i.test(error.message),
        `Unexpected Supabase error: ${error.code || ''} ${error.message}`
      );
    } else {
      assert.ok(Array.isArray(data));
      assert.equal(data.length, 0, 'Anon must not read rows from RLS-protected profiles');
    }

    const { data: userData, error: authError } = await client.auth.getUser('not-a-valid-jwt');
    assert.equal(userData?.user ?? null, null);
    assert.ok(authError, 'Expected auth error for invalid JWT');
  });
});
