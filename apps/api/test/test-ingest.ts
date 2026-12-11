// A real ingest API on 127.0.0.1 with one project and a test key, on a throwaway database. For SDK end-to-end tests.
import { randomUUID } from 'node:crypto';
import { createTestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { buildApp } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign } from './jwt-helpers';

export interface TestIngest {
  apiUrl: string;
  key: string;
  projectId: string;
  q: <R extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[]) => Promise<R[]>;
  close: () => Promise<void>;
}

export async function createTestIngest(): Promise<TestIngest> {
  const db = await createTestDatabase();
  const clock = new FakeClock(new Date().toISOString());
  const keys = await makeKeys();
  const app = buildApp({
    config: parseConfig({ APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' }),
    pool: db.poolAs('api'),
    logger: createLogger({ level: 'silent', name: 'test' }),
    verifyToken: createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 300, clock, keys: keys.resolver }),
  });
  const headers = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: randomUUID(), email: 'sdk@example.com' } })}` };
  const p = await app.inject({ method: 'POST', url: '/v1/projects', headers, payload: { name: 'sdk', workflow: 'supabase' } });
  const projectId = p.json<{ id: string }>().id;
  const k = await app.inject({ method: 'POST', url: `/v1/projects/${projectId}/environments/test/keys`, headers, payload: { label: 'sdk' } });
  const apiUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  return {
    apiUrl, projectId,
    key: k.json<{ secret: string }>().secret,
    q: async <R extends Record<string, unknown>>(sql: string, params: unknown[]) => (await db.admin.query<R>(sql, params)).rows,
    close: async () => {
      await app.close();
      await db.drop();
    },
  };
}
