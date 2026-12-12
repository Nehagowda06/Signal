import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { PermanentError, TransientError, createLogger, parseConfig } from '@signal/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type App } from '../src/app';

const config = parseConfig({ APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', HTTP_BODY_LIMIT_BYTES: '1024', SUPABASE_URL: 'http://localhost:54321' });
const PUBLIC = { config: { authz: 'public' as const } };
const lines: string[] = [];
const logger = createLogger({ level: 'info', name: 'test', destination: { write: (s: string) => void lines.push(s) } });

let migrated: TestDatabase;
let unmigrated: TestDatabase;
beforeAll(async () => {
  [migrated, unmigrated] = await Promise.all([createTestDatabase(), createTestDatabase({ migrate: false })]);
});
afterAll(async () => {
  await Promise.all([migrated.drop(), unmigrated.drop()]);
});

function build(db: TestDatabase): App {
  return buildApp({ config, pool: db.poolAs('api'), logger, verifyToken: () => Promise.reject(new Error('unused')) });
}

describe('health', () => {
  it('/healthz ok without DB', async () => {
    const app = build(unmigrated);
    const res = await app.inject('/healthz');
    expect([res.statusCode, res.json()]).toEqual([200, { status: 'ok' }]);
  });

  it('/readyz 200 at head (as least-priv api role)', async () => {
    const res = await build(migrated).inject('/readyz');
    expect([res.statusCode, res.json()]).toEqual([200, { status: 'ready' }]);
  });

  it('/readyz 503 not_ready when behind', async () => {
    const res = await build(unmigrated).inject('/readyz');
    expect(res.statusCode).toBe(503);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('not_ready');
  });

  it('/readyz 503 when DB gone', async () => {
    const dead = await createTestDatabase();
    const app = build(dead);
    await dead.drop();
    const res = await app.inject('/readyz');
    expect(res.statusCode).toBe(503);
  }, 180_000); // creating + migrating a database waits on the cluster-wide migration lock (grows with suites and migrations)
});

describe('request id', () => {
  it('generates, keeps valid, replaces malformed', async () => {
    const app = build(migrated);
    const gen = await app.inject('/healthz');
    expect(gen.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    const ok = await app.inject({ url: '/healthz', headers: { 'x-request-id': 'abc12345-ok' } });
    expect(ok.headers['x-request-id']).toBe('abc12345-ok');
    const bad = await app.inject({ url: '/healthz', headers: { 'x-request-id': 'bad id\r\nx' } });
    expect(bad.headers['x-request-id']).not.toContain('bad');
  });
});

describe('errors', () => {
  it('404 shape', async () => {
    const res = await build(migrated).inject('/nope');
    expect(res.statusCode).toBe(404);
    expect(res.json<{ error: Record<string, string> }>().error).toMatchObject({ code: 'not_found' });
  });

  it('AppError → stable code; unknown → generic 500 without leak', async () => {
    const app = build(migrated);
    app.get('/t', PUBLIC, () => { throw new TransientError('overloaded'); });
    app.get('/p', PUBLIC, () => { throw new PermanentError('invalid_request'); });
    app.get('/boom', PUBLIC, () => { throw new Error('SELECT secret FROM /etc/CANARYPATH'); });
    expect((await app.inject('/t')).statusCode).toBe(503);
    expect((await app.inject('/p')).statusCode).toBe(400);
    const boom = await app.inject('/boom');
    expect(boom.statusCode).toBe(500);
    expect(boom.body).not.toContain('CANARYPATH');
    expect(boom.json<{ error: { code: string; request_id: string } }>().error.code).toBe('internal_error');
  });

  it('oversize body → 413, malformed JSON → 400', async () => {
    const app = build(migrated);
    app.post('/e', PUBLIC, (_req, reply) => reply.send({}));
    const big = await app.inject({ method: 'POST', url: '/e', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ a: 'x'.repeat(2000) }) });
    expect(big.statusCode).toBe(413);
    const bad = await app.inject({ method: 'POST', url: '/e', headers: { 'content-type': 'application/json' }, payload: '{' });
    expect(bad.statusCode).toBe(400);
  });
});

describe('logs', () => {
  it('no query-string secrets in request logs', async () => {
    await build(migrated).inject('/healthz?token=CANARYQUERY');
    expect(lines.join('')).not.toContain('CANARYQUERY');
  });
});
