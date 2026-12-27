// Skipped when this folder has been copied out of the Signal repository.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Stripe from 'stripe';
import { fakeSignal, freePort, testSettings, waitForHttp } from '../../test-support/fake-signal.mjs';
import { checkSnippet } from '../../test-support/snippet-check.mjs';

const source = new URL('../../../src/lib/snippets.js', import.meta.url);

test('the Express code shown in the dashboard runs', { skip: !existsSync(source) }, async () => {
  const { SNIPPETS } = await import(source);
  const signal = await fakeSignal();
  const settings = testSettings(signal.url);
  const port = await freePort();
  const file = fileURLToPath(new URL('../.dashboard-snippet.mjs', import.meta.url));
  writeFileSync(file, `${SNIPPETS.custom.code}\napp.listen(${port});\n`);
  const server = spawn(process.execPath, [file], { env: { ...process.env, ...settings }, stdio: ['ignore', 'ignore', 'inherit'] });
  after(async () => { server.kill(); rmSync(file, { force: true }); await signal.close(); });
  await waitForHttp(`http://127.0.0.1:${port}/`);
  await checkSnippet({ stripe: new Stripe(settings.STRIPE_SECRET_KEY), signal, settings, endpoint: `http://127.0.0.1:${port}/webhooks/stripe` });
});

test('the API route code shown in the dashboard starts and reports its routes', { skip: !existsSync(source) }, async () => {
  const { ROUTE_SNIPPETS } = await import(source);
  const signal = await fakeSignal();
  const port = await freePort();
  const file = fileURLToPath(new URL('../.dashboard-snippet-route.mjs', import.meta.url));
  writeFileSync(file, `${ROUTE_SNIPPETS.custom.code}\napp.listen(${port});\n`);
  const server = spawn(process.execPath, [file], { env: { ...process.env, ...testSettings(signal.url) }, stdio: ['ignore', 'ignore', 'inherit'] });
  after(async () => { server.kill(); rmSync(file, { force: true }); await signal.close(); });
  await waitForHttp(`http://127.0.0.1:${port}/`); // an address the app does not have: the outside call in the example is not made
  await signal.until(() => signal.ofKind('request').some((r) => r.status === 404));
});

test('the GitHub code shown in the dashboard runs', { skip: !existsSync(source) }, async () => {
  const { GITHUB_SNIPPET } = await import(source);
  const signal = await fakeSignal();
  const settings = { ...testSettings(signal.url), GITHUB_WEBHOOK_SECRET: `gh-${'e'.repeat(32)}` };
  const port = await freePort();
  const file = fileURLToPath(new URL('../.dashboard-snippet-github.mjs', import.meta.url));
  writeFileSync(file, `${GITHUB_SNIPPET.code}\napp.listen(${port});\n`);
  const server = spawn(process.execPath, [file], { env: { ...process.env, ...settings }, stdio: ['ignore', 'ignore', 'inherit'] });
  after(async () => { server.kill(); rmSync(file, { force: true }); await signal.close(); });
  await waitForHttp(`http://127.0.0.1:${port}/`);
  const body = JSON.stringify({ after: 'abc' });
  const id = randomUUID();
  const res = await fetch(`http://127.0.0.1:${port}/webhooks/github`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-github-delivery': id, 'x-github-event': 'push',
      'x-hub-signature-256': `sha256=${createHmac('sha256', settings.GITHUB_WEBHOOK_SECRET).update(body).digest('hex')}`,
    },
    body,
  });
  assert.equal(res.status, 200);
  await signal.until(() => signal.ofKind('finish').length === 1);
  assert.equal(signal.ofKind('finish')[0].outcome, 'processed');
  assert.equal(signal.ofKind('verified')[0].event_id, id);
});
