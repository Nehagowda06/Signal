import type { App } from './app';

// Browser access for OUR dashboard only (exact origin allowlist, no wildcard, no cookies: auth is a Bearer token).
// Ingest, health and token-link routes never get CORS headers: nothing there is meant to be called from a browser page.
const DASHBOARD_PATH = /^\/v1\/(me|projects)(?=[/?]|$)/;

export function installCors(app: App, origins: readonly string[]): void {
  const allowed = new Set(origins);
  app.addHook('onRequest', (req, reply, done) => {
    if (!DASHBOARD_PATH.test(req.url)) {
      done();
      return;
    }
    void reply.header('vary', 'Origin');
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !allowed.has(origin)) {
      done();
      return;
    }
    void reply.header('access-control-allow-origin', origin).header('access-control-expose-headers', 'retry-after, x-request-id');
    // Preflight carries no credentials and touches no data: answered here, before routing and auth.
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method'] !== undefined) {
      void reply
        .header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE')
        .header('access-control-allow-headers', 'authorization, content-type')
        .header('access-control-max-age', '600')
        .status(204)
        .send();
      return;
    }
    done();
  });
}
