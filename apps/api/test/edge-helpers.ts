// Shared setup for the example Edge Function proofs (P2.1): a workspace copy of the example, the SDK built and packed
// from this checkout, a stand-in npm registry (the package is not published) and the real ingest API with one project.
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createTestDatabase, type TestDatabase } from '@signal/db/testing';
import { createLogger, parseConfig } from '@signal/shared';
import { FakeClock } from '@signal/shared/testing';
import { buildApp, type App } from '../src/app';
import { createTokenVerifier } from '../src/auth/verifier';
import { AUDIENCE, ISSUER, makeKeys, sign } from './jwt-helpers';

const root = resolve(import.meta.dirname, '../../..');

export const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  return (server.address() as { port: number }).port;
};
export const freePort = async (): Promise<number> => {
  const s = createServer();
  const port = await listen(s);
  await new Promise<void>((ok) => s.close(() => { ok(); }));
  return port;
};
export async function until<T>(what: string, fn: () => Promise<T | undefined>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

export interface DeliveryRow { provider: string; outcome: string | null; signature: string; sdk_runtime: string; steps: { name: string; ok: boolean }[] | null }

export interface EdgeProof {
  /** Copy of examples/supabase-stripe, with the single-file SDK in place. */
  project: string;
  fnDir: (name: string) => string;
  apiUrl: string;
  apiPort: number;
  registryPort: number;
  key: string;
  tarballHits: () => number;
  deliveries: () => Promise<DeliveryRow[]>;
  close: () => Promise<void>;
}

export async function setupEdgeProof(): Promise<EdgeProof> {
  const work = mkdtempSync(join(tmpdir(), 'signal-edge-'));
  const project = join(work, 'supabase-stripe');
  const fnDir = (name: string): string => join(project, 'supabase/functions', name);
  cpSync(join(root, 'examples/supabase-stripe'), project, { recursive: true });

  const sdk = join(work, 'sdk'); // own copy: the SDK's tests rebuild packages/sdk/dist while this runs
  mkdirSync(sdk);
  cpSync(join(root, 'packages/sdk/package.json'), join(sdk, 'package.json'));
  execSync(`node scripts/build.mjs "${sdk}"`, { cwd: join(root, 'packages/sdk'), stdio: 'pipe' });
  cpSync(join(sdk, 'dist/signal-sdk.min.mjs'), join(fnDir('proof-file'), 'signal-sdk.js'));

  const registry = await startRegistry(sdk, work);

  const db: TestDatabase = await createTestDatabase();
  const clock = new FakeClock(new Date().toISOString());
  const keys = await makeKeys();
  const app: App = buildApp({
    config: parseConfig({ APP_ENV: 'test', DATABASE_URL: 'postgres://localhost/x', SUPABASE_URL: 'http://localhost:54321' }),
    pool: db.poolAs('api'),
    logger: createLogger({ level: 'silent', name: 'test' }),
    verifyToken: createTokenVerifier({ issuer: ISSUER, audience: AUDIENCE, clockSkewSeconds: 300, clock, keys: keys.resolver }),
  });
  const headers = { authorization: `Bearer ${await sign(clock, { key: keys.privateKey, claims: { sub: randomUUID(), email: 'edge@example.com' } })}` };
  const p = await app.inject({ method: 'POST', url: '/v1/projects', headers, payload: { name: 'edge', workflow: 'supabase' } });
  const projectId = p.json<{ id: string }>().id;
  const k = await app.inject({ method: 'POST', url: `/v1/projects/${projectId}/environments/test/keys`, headers, payload: { label: 'edge' } });
  const apiUrl = await app.listen({ host: '127.0.0.1', port: 0 });

  return {
    project, fnDir, apiUrl,
    apiPort: Number(new URL(apiUrl).port),
    registryPort: registry.port,
    key: k.json<{ secret: string }>().secret,
    tarballHits: registry.hits,
    deliveries: async () => (await db.admin.query<DeliveryRow & Record<string, unknown>>(
      'SELECT provider, outcome, signature, sdk_runtime, steps FROM deliveries WHERE project_id = $1 ORDER BY first_received_at', [projectId])).rows,
    close: async () => {
      registry.server.close();
      await app.close();
      await db.drop();
      rmSync(work, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** Answers only what `npm:` needs: one packument and one tarball. */
async function startRegistry(sdk: string, work: string): Promise<{ server: Server; port: number; hits: () => number }> {
  const packed = (JSON.parse(execSync(`npm pack --json --pack-destination "${work}"`, { cwd: sdk, stdio: 'pipe' }).toString()) as { filename: string; version: string; integrity: string; shasum: string }[])[0];
  if (packed === undefined) throw new Error('npm pack returned nothing');
  const tarball = readFileSync(join(work, packed.filename));
  let hits = 0;
  const server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '').split('?')[0] ?? '');
    if (path === '/sdk.tgz') {
      hits += 1;
      res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(tarball);
      return;
    }
    if (path !== '/@signal-sdk/monitor') {
      res.writeHead(404).end();
      return;
    }
    const dist = { tarball: `http://${req.headers.host ?? ''}/sdk.tgz`, integrity: packed.integrity, shasum: packed.shasum };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      name: '@signal-sdk/monitor', 'dist-tags': { latest: packed.version },
      versions: { [packed.version]: { name: '@signal-sdk/monitor', version: packed.version, dist } },
    }));
  });
  return { server, port: await listen(server), hits: () => hits };
}
