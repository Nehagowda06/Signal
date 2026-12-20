// Runs the built app (`next start`) with a stand-in Signal and real Stripe signatures.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { fakeSignal, freePort, testSettings, waitForHttp } from '../../test-support/fake-signal.mjs';
import { runScenarios } from '../../test-support/scenarios.mjs';
import { checkSnippet } from '../../test-support/snippet-check.mjs';

const signal = await fakeSignal();
const settings = testSettings(signal.url);
const port = await freePort();
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const server = spawn(process.execPath, [next, 'start', '-p', String(port), '-H', '127.0.0.1'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, ...settings, NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
after(async () => { server.kill(); await signal.close(); });

test('Next.js + Stripe example', async (t) => {
  await waitForHttp(`http://127.0.0.1:${port}/`);
  await runScenarios({ t, stripe: new Stripe(settings.STRIPE_SECRET_KEY), signal, settings, endpoint: `http://127.0.0.1:${port}/api/webhooks/stripe` });
});

test('the Next.js code shown in the dashboard runs', { skip: !existsSync(new URL('../app/api/dashboard-snippet/route.ts', import.meta.url)) }, async () => {
  await waitForHttp(`http://127.0.0.1:${port}/`);
  await checkSnippet({ stripe: new Stripe(settings.STRIPE_SECRET_KEY), signal, settings, endpoint: `http://127.0.0.1:${port}/api/dashboard-snippet` });
});
