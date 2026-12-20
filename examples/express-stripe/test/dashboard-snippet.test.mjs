// Skipped when this folder has been copied out of the Signal repository.
import { spawn } from 'node:child_process';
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
