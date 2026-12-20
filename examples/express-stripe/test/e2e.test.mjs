// Runs the real server with a stand-in Signal and real Stripe signatures.
import { spawn } from 'node:child_process';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { fakeSignal, freePort, testSettings, waitForHttp } from '../../test-support/fake-signal.mjs';
import { runScenarios } from '../../test-support/scenarios.mjs';

const signal = await fakeSignal();
const settings = testSettings(signal.url);
const port = await freePort();
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, ...settings, PORT: String(port) },
  stdio: ['ignore', 'ignore', 'inherit'],
});
after(async () => { server.kill(); await signal.close(); });

test('Express + Stripe example', async (t) => {
  await waitForHttp(`http://127.0.0.1:${port}/healthz`);
  await runScenarios({ t, stripe: new Stripe(settings.STRIPE_SECRET_KEY), signal, settings, endpoint: `http://127.0.0.1:${port}/webhooks/stripe` });
});
