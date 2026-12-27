// Runs the built app (`next start`) with a stand-in Signal and real Stripe signatures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { fakeSignal, freePort, testSettings, waitForHttp } from '../../test-support/fake-signal.mjs';
import { fakeSupabase } from '../../test-support/fake-supabase.mjs';
import { runScenarios } from '../../test-support/scenarios.mjs';
import { checkSnippet } from '../../test-support/snippet-check.mjs';

const signal = await fakeSignal();
const supabaseKey = `sb-${'d'.repeat(32)}`;
const database = await fakeSupabase(supabaseKey);
const settings = { ...testSettings(signal.url), SUPABASE_URL: database.url, SUPABASE_SECRET_KEY: supabaseKey };
const port = await freePort();
const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
const server = spawn(process.execPath, [next, 'start', '-p', String(port), '-H', '127.0.0.1'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, ...settings, NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
after(async () => { server.kill(); await signal.close(); await database.close(); });

test('Next.js + Stripe example', async (t) => {
  await waitForHttp(`http://127.0.0.1:${port}/`);
  await runScenarios({ t, stripe: new Stripe(settings.STRIPE_SECRET_KEY), signal, settings, endpoint: `http://127.0.0.1:${port}/api/webhooks/stripe` });
  await t.test('the paid event is stored once with its change, and the failed one left nothing behind', () => {
    assert.equal(database.subscriptions.get('cus_1').status, 'active');
    assert.deepEqual([...database.events], ['evt_paid']);
  });
});

test('API routes in a real Next.js server', async (t) => {
  const base = `http://127.0.0.1:${port}`;
  await waitForHttp(`${base}/`);
  const reported = (route) => signal.ofKind('request').filter((r) => r.phase === 'end' && r.route === route).map((r) => r.status);

  await t.test('success, a refusal, a crash and a stream keep their answers and are reported by route name', async () => {
    const ok = await fetch(`${base}/api/orders/canary-order?token=canary-token`);
    assert.deepEqual([ok.status, await ok.json()], [200, { id: 'canary-order', status: 'shipped' }]);
    assert.equal((await fetch(`${base}/api/orders/missing`)).status, 404);
    assert.equal((await fetch(`${base}/api/orders/crash`)).status, 500);
    assert.equal(await (await fetch(`${base}/api/orders/stream`)).text(), 'one two three');
    await signal.until(() => reported('/api/orders/[id]').length === 4);
    assert.deepEqual(reported('/api/orders/[id]').sort(), [200, 200, 404, 500]);
  });

  await t.test('Pages Router handlers are reported too', async () => {
    assert.equal((await fetch(`${base}/api/legacy`)).status, 200);
    assert.equal((await fetch(`${base}/api/legacy?fail=1`)).status, 500);
    await signal.until(() => reported('/api/legacy').length === 2);
    assert.deepEqual(reported('/api/legacy').sort(), [200, 500]);
  });

  await t.test('no real path, query or answer value is sent', () => {
    assert.doesNotMatch(signal.raw.join('\n'), /canary|shipped|order lookup failed/);
  });
});

test('the Next.js code shown in the dashboard runs', { skip: !existsSync(new URL('../app/api/dashboard-snippet/route.ts', import.meta.url)) }, async () => {
  await waitForHttp(`http://127.0.0.1:${port}/`);
  await checkSnippet({ stripe: new Stripe(settings.STRIPE_SECRET_KEY), signal, settings, endpoint: `http://127.0.0.1:${port}/api/dashboard-snippet` });
});
