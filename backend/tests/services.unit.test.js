'use strict';

// Test unitari di sicurezza e logica dei service (con client Supabase simulato in memoria):
// verifica prevenzione mass assignment, gestione 0 righe RLS (403/404), scope immutabile,
// escaping della ricerca PostgREST/ILIKE e vincoli di stato dei time log.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { AppError } = require('../src/middleware/errorHandler');
const profilesService = require('../src/services/profilesService');
const teamsService = require('../src/services/teamsService');
const categoriesService = require('../src/services/categoriesService');
const tasksService = require('../src/services/tasksService');
const timeLogsService = require('../src/services/timeLogsService');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';

// Crea un finto client Supabase con fluent API per registrare le query invocate dai service.
function createQuerySpy(responsesByTable) {
  const calls = [];
  return {
    calls,
    from(table) {
      const ops = [];
      const builder = {
        _table: table,
        _ops: ops,
      };
      for (const method of ['select', 'insert', 'update', 'delete', 'upsert', 'eq', 'is', 'not', 'in', 'or', 'gte', 'lte', 'order', 'range']) {
        builder[method] = (...args) => {
          ops.push([method, args]);
          return builder;
        };
      }
      const resolve = () => {
        calls.push({ table, ops });
        const handler = responsesByTable[table];
        if (typeof handler === 'function') {
          return handler(ops);
        }
        return handler ?? { data: [], error: null };
      };
      builder.single = () => Promise.resolve(resolve());
      builder.maybeSingle = () => Promise.resolve(resolve());
      builder.then = (onFulfilled, onRejected) => Promise.resolve(resolve()).then(onFulfilled, onRejected);
      return builder;
    },
  };
}

describe('service security and edge cases', () => {
  it('profilesService.updateMyProfile rejects app_role with 403 FORBIDDEN', async () => {
    const supabase = createQuerySpy({});
    await assert.rejects(
      () => profilesService.updateMyProfile(supabase, USER_ID, { app_role: 'founder', full_name: 'Alice' }),
      (err) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN'
    );
    assert.equal(supabase.calls.length, 0);
  });

  it('profilesService.updateMyProfile strips user_id/email and rejects empty patch', async () => {
    const supabase = createQuerySpy({});
    await assert.rejects(
      () => profilesService.updateMyProfile(supabase, USER_ID, { user_id: OTHER_USER_ID, email: 'evil@x.com' }),
      (err) => err instanceof AppError && err.status === 400 && err.code === 'VALIDATION_ERROR'
    );
  });

  it('teamsService.createTeam ignores client created_by and uses authenticated userId', async () => {
    const supabase = createQuerySpy({
      teams: (ops) => {
        const insertOp = ops.find(([m]) => m === 'insert');
        return { data: { id: 1, ...insertOp[1][0] }, error: null };
      },
    });
    const created = await teamsService.createTeam(supabase, USER_ID, {
      name: 'Core',
      created_by: OTHER_USER_ID,
    });
    assert.equal(created.created_by, USER_ID);
  });

  it('teamsService.deleteTeam returns 403 when visible team delete affects 0 rows, 404 when absent', async () => {
    let callCount = 0;
    const forbiddenClient = createQuerySpy({
      teams: () => {
        callCount += 1;
        return callCount === 1
          ? { data: [], error: null }
          : { data: { id: 1 }, error: null };
      },
    });
    await assert.rejects(
      () => teamsService.deleteTeam(forbiddenClient, 1),
      (err) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN'
    );

    const notFoundClient = createQuerySpy({
      teams: () => ({ data: [], error: null }),
    });
    // Verifica il caso 404 (team inesistente/invisibile sotto RLS).
    const nf = createQuerySpy({
      teams: (ops) => (ops.some(([m]) => m === 'delete') ? { data: [], error: null } : { data: null, error: null }),
    });
    await assert.rejects(
      () => teamsService.deleteTeam(nf, 999),
      (err) => err instanceof AppError && err.status === 404 && err.code === 'NOT_FOUND'
    );
    assert.ok(notFoundClient);
  });

  it('categoriesService.updateCategory rejects scope mutation with 400 IMMUTABLE_SCOPE', async () => {
    const supabase = createQuerySpy({});
    await assert.rejects(
      () => categoriesService.updateCategory(supabase, 5, { team_id: 2 }),
      (err) => err instanceof AppError && err.status === 400 && err.code === 'IMMUTABLE_SCOPE'
    );
    await assert.rejects(
      () => categoriesService.updateCategory(supabase, 5, { owner_id: OTHER_USER_ID }),
      (err) => err instanceof AppError && err.status === 400 && err.code === 'IMMUTABLE_SCOPE'
    );
  });

  // Verifica il doppio escaping: prima per LIKE (%, _, \) poi per le stringhe quotate di PostgREST.
  it('tasksService.listTasks escapes LIKE wildcards and PostgREST syntax in search', async () => {
    const supabase = createQuerySpy({ tasks: { data: [], error: null } });
    await tasksService.listTasks(supabase, USER_ID, {
      search: '50%_a,b)"\\c',
    });
    assert.equal(supabase.calls.length, 1);
    const orOp = supabase.calls[0].ops.find(([m]) => m === 'or');
    assert.ok(orOp, 'Expected .or() call for search');
    const filter = orOp[1][0];
    assert.ok(filter.startsWith('title.ilike."%'), filter);
    assert.ok(filter.includes(',description.ilike."%'), filter);
    assert.equal(
      filter,
      'title.ilike."%50\\\\%\\\\_a,b)\\"\\\\\\\\c%",description.ilike."%50\\\\%\\\\_a,b)\\"\\\\\\\\c%"'
    );
  });

  it('tasksService.createTask enforces personal XOR team and server-side created_by', async () => {
    const supabase = createQuerySpy({
      tasks: (ops) => {
        const insertOp = ops.find(([m]) => m === 'insert');
        return { data: { id: 10, ...insertOp[1][0] }, error: null };
      },
      task_categories: { data: [], error: null },
      task_assignees: { data: [], error: null },
    });

    const personal = await tasksService.createTask(supabase, USER_ID, {
      title: 'Personal',
      owner_id: OTHER_USER_ID,
      created_by: OTHER_USER_ID,
    });
    assert.equal(personal.owner_id, USER_ID);
    assert.equal(personal.team_id, null);
    assert.equal(personal.created_by, USER_ID);

    const teamTask = await tasksService.createTask(supabase, USER_ID, {
      title: 'Team',
      team_id: 3,
      owner_id: OTHER_USER_ID,
      created_by: OTHER_USER_ID,
    });
    assert.equal(teamTask.team_id, 3);
    assert.equal(teamTask.owner_id, null);
    assert.equal(teamTask.created_by, USER_ID);
  });

  // Il vincolo unico parziale uq_time_logs_one_running_per_user restituisce 23505 -> 409 TIMER_ALREADY_RUNNING.
  it('timeLogsService.startTimer maps 23505 to 409 TIMER_ALREADY_RUNNING', async () => {
    const supabase = createQuerySpy({
      time_logs: { data: null, error: { code: '23505', message: 'duplicate key' } },
    });
    await assert.rejects(
      () => timeLogsService.startTimer(supabase, USER_ID, { task_id: 1 }),
      (err) => err instanceof AppError && err.status === 409 && err.code === 'TIMER_ALREADY_RUNNING'
    );
  });

  it('timeLogsService.createTimeLog rejects invalid combinations', async () => {
    const supabase = createQuerySpy({});
    await assert.rejects(
      () => timeLogsService.createTimeLog(supabase, USER_ID, { task_id: 1, started_at: '2026-05-01T10:00:00Z' }),
      (err) => err instanceof AppError && err.status === 400
    );
    await assert.rejects(
      () => timeLogsService.createTimeLog(supabase, USER_ID, {
        task_id: 1,
        started_at: '2026-05-01T10:00:00Z',
        ended_at: '2026-05-01T11:00:00Z',
        duration_seconds: 3600,
      }),
      (err) => err instanceof AppError && err.status === 400
    );
    await assert.rejects(
      () => timeLogsService.createTimeLog(supabase, USER_ID, { task_id: 1, duration_seconds: 0 }),
      (err) => err instanceof AppError && err.status === 400
    );
  });
});
