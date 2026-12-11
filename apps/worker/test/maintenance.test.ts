import { deleteAccount, withUserTx } from '@signal/db';
import { createTestDatabase, createTestTenant, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseWorkerConfig, PermanentError, TransientError } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuthAdmin } from '../src/account/auth-admin';
import { every, runMaintenance } from '../src/maintenance';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
});

const settings = { url: 'https://auth.example.test', serviceRoleKey: 'k'.repeat(40), timeoutMs: 1000 };
const fakeFetch = (reply: number | Error, calls: { url: string; init: RequestInit | undefined }[] = []): typeof fetch =>
  (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(url instanceof Request ? url.url : url), init });
    return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(new Response(reply === 204 ? null : '{}', { status: reply }));
  };

describe('auth admin client', () => {
  it('DELETE with the service key; gone or already gone = done', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    for (const status of [200, 204, 404]) await createAuthAdmin(settings, fakeFetch(status, calls)).deleteUser('11111111-1111-4111-8111-111111111111');
    expect(calls[0]?.url).toBe('https://auth.example.test/auth/v1/admin/users/11111111-1111-4111-8111-111111111111');
    expect(calls[0]?.init).toMatchObject({ method: 'DELETE', redirect: 'error', headers: { apikey: settings.serviceRoleKey, authorization: `Bearer ${settings.serviceRoleKey}` } });
  });

  it('classifies failures and never puts the key in the error', async () => {
    for (const reply of [429, 503, new TypeError('refused')]) {
      await expect(createAuthAdmin(settings, fakeFetch(reply)).deleteUser('u')).rejects.toBeInstanceOf(TransientError);
    }
    const denied = await createAuthAdmin(settings, fakeFetch(401)).deleteUser('u').catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(PermanentError);
    expect(`${String(denied)}${JSON.stringify(denied)}`).not.toContain(settings.serviceRoleKey);
  });
});

describe('maintenance run', () => {
  const config = parseWorkerConfig({ APP_ENV: 'test', WORKER_DATABASE_URL: 'postgres://localhost/x' });
  const logger = createLogger({ level: 'silent', name: 'test' });

  it('removes sign-in records; a failure is retried later, not dropped; deleted projects are purged', async () => {
    const api = db.poolAs('api');
    const t = await createTestTenant(api);
    await withUserTx(api, t.userId, (tx) => deleteAccount(tx));
    const clock = new FakeClock('2026-06-01T12:00:00Z');
    const calls: string[] = [];
    let fail = true;
    const deps = {
      pool: db.poolAs('worker_core'), clock, logger, settings: config.maintenance, random: () => 0.5,
      authAdmin: { deleteUser: (id: string): Promise<void> => { calls.push(id); return fail ? Promise.reject(new TransientError('internal_error')) : Promise.resolve(); } },
    };
    const state = async () => (await db.admin.query<{ done: boolean; attempts: number }>(
      'SELECT auth_deleted_at IS NOT NULL AS done, auth_delete_attempts AS attempts FROM users WHERE id = $1', [t.userId])).rows[0];
    await runMaintenance(deps);
    expect(await state()).toEqual({ done: false, attempts: 1 });
    expect((await db.admin.query('SELECT 1 FROM projects WHERE id = $1', [t.projectId])).rowCount).toBe(0);
    await runMaintenance(deps); // not due yet
    expect(calls).toEqual([t.userId]);
    fail = false;
    clock.advance(60_000);
    await runMaintenance(deps);
    expect(await state()).toEqual({ done: true, attempts: 1 });
  });

  it('defaults: 30 days for data, 90 for resolved incidents, 5000 rows per batch; production needs the admin key', () => {
    expect(config.maintenance).toMatchObject({ days: 30, incidentDays: 90, batch: 5000 });
    expect(config.authAdmin).toBeNull();
    expect(() => parseWorkerConfig({ APP_ENV: 'test', WORKER_DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:1' })).toThrow('SUPABASE_SERVICE_ROLE_KEY');
  });

  it('periodic task: never overlaps, errors reported, stops', async () => {
    let running = 0;
    let max = 0;
    let runs = 0;
    const errors: unknown[] = [];
    const stop = every(5, async () => {
      runs += 1;
      running += 1;
      max = Math.max(max, running);
      await new Promise((r) => setTimeout(r, 25));
      running -= 1;
      throw new Error('boom');
    }, (e) => errors.push(e));
    await new Promise((r) => setTimeout(r, 90));
    stop();
    const after = runs;
    await new Promise((r) => setTimeout(r, 60));
    expect(max).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
    expect(runs).toBe(after);
  });
});
