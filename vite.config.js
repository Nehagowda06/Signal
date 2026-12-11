import { readFile } from 'node:fs/promises';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// The SDK is not on a package registry: the dashboard serves its single-file build for pasting into an app.
const SDK_FILE = new URL('./packages/sdk/dist/signal-sdk.min.mjs', import.meta.url);

function serveSdk() {
  return {
    name: 'serve-sdk',
    configureServer(server) {
      server.middlewares.use('/signal-sdk.mjs', (_request, response) => {
        readFile(SDK_FILE).then(
          body => { response.setHeader('content-type', 'text/javascript'); response.end(body); },
          () => { response.statusCode = 404; response.end('Build it first: pnpm --filter @signal-sdk/monitor build'); },
        );
      });
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'signal-sdk.mjs', source: await readFile(SDK_FILE) });
    },
  };
}

// Content-Security-Policy for the built dashboard. Written at build time because the two hosts it may call come from
// config. Header-only protections (frame-ancestors, HSTS, nosniff, referrer) live in vercel.json.
function contentSecurityPolicy(env) {
  const hosts = [env.VITE_API_BASE_URL, env.VITE_SUPABASE_URL].flatMap(value => {
    try { return [new URL(value).origin]; } catch { return []; }
  });
  const policy = [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com', "img-src 'self' data:", `connect-src ${["'self'", ...new Set(hosts)].join(' ')}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'self'",
  ].join('; ');
  return {
    name: 'content-security-policy',
    apply: 'build',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig(({ mode }) => ({ plugins: [react(), serveSdk(), contentSecurityPolicy(loadEnv(mode, process.cwd(), 'VITE_'))] }));
