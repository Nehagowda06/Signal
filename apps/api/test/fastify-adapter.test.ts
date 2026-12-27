import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMonitor, type Monitor } from '../../../packages/sdk/src';

// P4.1: the Fastify plugin in a real Fastify server, for the endings routes.e2e.test.ts does not cover.
// The collector is a stand-in that keeps what the SDK sends.
interface Sent { kind: string; phase?: string; route?: string; status?: number }
const sent: Sent[] = [];
let collector: FastifyInstance;
let app: FastifyInstance;
let monitor: Monitor;
let base: string;

beforeAll(async () => {
  collector = Fastify();
  collector.post<{ Body: { records: Sent[] } }>('/v1/ingest', (req, reply) => { sent.push(...req.body.records); return reply.status(202).send({}); });
  const ingestUrl = await collector.listen({ port: 0, host: '127.0.0.1' });
  monitor = createMonitor({ apiKey: `sig_test_${'a'.repeat(43)}`, ingestUrl });
  app = Fastify();
  await app.register(monitor.fastify({ shape: true }));
  app.get('/rejects', () => Promise.reject(new Error('canary-error')));
  app.get('/stream', (_req, reply) => reply.type('text/plain').send(new Response('one two').body));
  app.get('/hangs', () => new Promise(() => undefined));
  base = await app.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(async () => {
  await monitor.close();
  app.server.closeAllConnections();
  await app.close();
  await collector.close();
});

const statuses = (route: string): (number | undefined)[] => sent.filter((r) => r.kind === 'request' && r.phase === 'end' && r.route === route).map((r) => r.status);

describe('Fastify plugin', () => {
  it('an async rejection is one 500 and a stream passes through unchanged', async () => {
    expect((await fetch(`${base}/rejects`)).status).toBe(500);
    expect(await (await fetch(`${base}/stream`)).text()).toBe('one two');
    await expect.poll(() => [statuses('/rejects'), statuses('/stream')]).toEqual([[500], [200]]);
  });

  it('a caller who leaves early is 499, not a failure of the app', async () => {
    await expect(fetch(`${base}/hangs`, { signal: AbortSignal.timeout(100) })).rejects.toThrow();
    await expect.poll(() => statuses('/hangs')).toEqual([499]);
  });

  it('an unknown address is never sent as typed, and no error text leaves', async () => {
    expect((await fetch(`${base}/canary-path?canary=1`)).status).toBe(404);
    await expect.poll(() => sent.some((r) => r.status === 404)).toBe(true);
    expect(JSON.stringify(sent)).not.toContain('canary');
  });
});
