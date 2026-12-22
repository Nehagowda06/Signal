import { assembleApi } from './assemble';
import type { App } from './app';

// Serverless entry (Vercel Node function): the same Fastify app, handed each request instead of listening on a port.
// Built once per warm instance. A failed build (bad config, unreachable settings) is retried on the next request and
// answers a fixed 503 meanwhile: no detail reaches the caller, the reason is in the function log.

// Wrapped in an object: a Fastify instance is itself thenable, and must not be returned from an async function bare.
let booting: Promise<{ app: App }> | undefined;

function boot(): Promise<{ app: App }> {
  booting ??= (async (): Promise<{ app: App }> => {
    try {
      // Vercel replaces any X-Forwarded-For a caller sends with the real address: without it every caller shares one limit.
      const { app } = assembleApi({ platformProxy: true });
      await app.ready();
      return { app };
    } catch (err) {
      booting = undefined;
      console.error(JSON.stringify({ level: 'error', service: 'api', msg: 'boot failed', err: err instanceof Error ? err.message : 'unknown' }));
      throw err;
    }
  })();
  return booting;
}

// Node's request and response, as far as this file touches them (no http module import: I9).
interface NodeRes {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body: string): unknown;
}

export default async function handler(req: object, res: NodeRes): Promise<void> {
  let app: App;
  try {
    ({ app } = await boot());
  } catch {
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.setHeader('retry-after', '5');
    res.end(JSON.stringify({ error: { code: 'not_ready', message: 'Service is not ready' } }));
    return;
  }
  app.server.emit('request', req, res);
}
