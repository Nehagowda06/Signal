import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Frontend (src/): correctness rules only (undefined or unused names, raw sinks). A build alone does not catch a
// missing import: the page crashes in the browser instead.
const BROWSER_GLOBALS = [
  'window', 'document', 'navigator', 'console', 'fetch', 'Response', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'sessionStorage', 'performance', 'ResizeObserver', 'IntersectionObserver',
];
const EGRESS_MODULES = [
  'http', 'https', 'http2', 'net', 'tls', 'dgram',
  'node:http', 'node:https', 'node:http2', 'node:net', 'node:tls', 'node:dgram',
  'undici', 'axios', 'node-fetch', 'got', 'superagent', 'ky', 'needle', 'request',
];

export default defineConfig(
  { ignores: ['src/lib/api-types.d.ts', 'public/**', '**/dist/**', '**/node_modules/**', '**/coverage/**', 'vite.config.js',
    'examples/**', 'apps/api/test/fixtures/**', 'deploy/**', 'demos/**/*.ts'] }, // Deno code: type-checked by `deno check` in apps/api/test/edge-example*.test.ts and p2-exit.test.ts
  js.configs.recommended,
  {
    files: ['src/**/*.{js,jsx}', 'web-test/**/*.{js,jsx}'],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } }, globals: Object.fromEntries(BROWSER_GLOBALS.map((name) => [name, 'readonly'])) },
    rules: { eqeqeq: ['error', 'always'], 'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error',
      'no-unused-vars': ['error', { varsIgnorePattern: '^React$' }],
    },
  },
  {
    // Demo apps: plain JavaScript on web-standard APIs, run by Vercel functions and a Supabase Edge Function.
    files: ['demos/**/*.js', 'web-test/demos.test.js'],
    languageOptions: { globals: Object.fromEntries(['window', 'process', 'fetch', 'Request', 'Response', 'URL', 'URLSearchParams', 'TextEncoder', 'crypto'].map((name) => [name, 'readonly'])) },
    rules: { eqeqeq: ['error', 'always'], 'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error' },
  },
  {
    // Frozen marketing page: carries unused icon imports; harmless, left untouched.
    files: ['src/pages/Home.jsx'],
    rules: { 'no-unused-vars': 'off' },
  },
  {
    files: ['**/*.ts'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'no-empty': 'error',
      eqeqeq: ['error', 'always'],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      // I9: customer-supplied URL fetch only via safeFetch (P1.7) / SDK.
      'no-restricted-imports': ['error', { paths: EGRESS_MODULES.map((name) => ({ name, message: 'Egress only via safeFetch or SDK (I9).' })) }],
      'no-restricted-globals': ['error', { name: 'fetch', message: 'Egress only via safeFetch or SDK (I9).' }],
      // Config module only reader of env.
      'no-restricted-syntax': ['error', {
        selector: "MemberExpression[object.name='process'][property.name='env']",
        message: 'Read env only in config.ts / bin / test harness.',
      }],
    },
  },
  {
    // Plain-JS tooling/smoke scripts run under Node/Deno/Bun.
    files: ['**/*.mjs'],
    languageOptions: { globals: { URL: 'readonly', console: 'readonly', process: 'readonly' } },
  },
  {
    files: ['**/config.ts', '**/bin/**/*.ts', '**/testing.ts', '**/global-setup.ts', '**/*.live.test.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // Opt-in live test talks to OUR configured Supabase test project (not customer-supplied URL).
    files: ['**/*.live.test.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
  {
    // Email provider client: URL comes from OUR config (RESEND_API_URL), never from a customer (see file header).
    // Auth-provider admin client: same rule (URL from OUR config).
    files: ['apps/worker/src/alerts/resend.ts', 'apps/worker/test/resend.test.ts', 'apps/worker/src/account/auth-admin.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
  {
    // safeFetch = THE egress for customer-supplied URLs (I9): the only place allowed to use http/https/dns primitives
    // (+ its tests, which run local servers). Everything else must call it.
    files: ['apps/worker/src/monitor/safe-fetch.ts', 'apps/worker/test/safe-fetch.test.ts', 'apps/worker/test/cors-check.test.ts', 'apps/worker/test/dns-servers.test.ts'],
    rules: { 'no-restricted-imports': 'off', 'no-restricted-globals': 'off' },
  },
  {
    // Real-binary smoke test runs a local fake email provider over HTTP.
    files: ['apps/worker/test/main.smoke.test.ts', 'apps/worker/test/monitor-main.smoke.test.ts', 'apps/worker/test/fake-smtp.ts', 'apps/worker/test/tick.test.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  {
    // Edge example proofs: read DENO_BIN / SUPABASE_BIN, run a stand-in npm registry, call functions they started (local only).
    files: ['apps/api/test/edge-example.test.ts', 'apps/api/test/edge-example-stripe.test.ts', 'apps/api/test/edge-example-resend.test.ts', 'apps/api/test/edge-runtime.smoke.test.ts', 'apps/api/test/routes.e2e.test.ts', 'apps/api/test/fastify-adapter.test.ts', 'apps/api/test/p3p4-exit.test.ts', 'packages/sdk/test/expect.test.ts', 'apps/api/test/edge-helpers.ts', 'apps/api/test/p2-exit.test.ts', 'apps/api/test/stripe-adapter.test.ts', 'apps/api/test/supabase-db.test.ts'],
    rules: { 'no-restricted-imports': 'off', 'no-restricted-globals': 'off', 'no-restricted-syntax': 'off' },
  },
  {
    // P1 exit demo: local fake servers, and fetch only to the API it started itself on 127.0.0.1.
    files: ['apps/worker/test/exit-demo.test.ts'],
    rules: { 'no-restricted-imports': 'off', 'no-restricted-globals': 'off' },
  },
  {
    // SDK is customer-side code: it MAY call fetch (that is its job) and tests may use Node.
    files: ['packages/sdk/**/*.ts'],
    rules: { 'no-restricted-imports': 'off', 'no-restricted-globals': 'off', 'no-restricted-syntax': 'off' },
  },
  {
    // SDK tests deliberately throw non-Error values and use async stubs.
    files: ['packages/sdk/test/**/*.ts'],
    rules: { '@typescript-eslint/only-throw-error': 'off', '@typescript-eslint/require-await': 'off' },
  },
  {
    // SDK runtime code: web-standard APIs only (Node, Deno, Vercel Node + Edge). No Node globals/modules.
    files: ['packages/sdk/src/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [{ regex: '^(node:|(fs|path|os|http|https|net|tls|crypto|buffer|stream|util|zlib|child_process)$)', message: 'SDK: web-standard APIs only.' }] }],
      'no-restricted-globals': ['error',
        ...['process', 'Buffer', 'require', 'module', '__dirname', '__filename', 'global', 'setImmediate', 'clearImmediate'].map((name) => ({ name, message: 'SDK: web-standard APIs only (must run on Deno/Edge).' })),
      ],
    },
  },
);
