// Runs the real server and signs deliveries the way GitHub does (X-Hub-Signature-256).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeSignal, freePort, testSettings, waitForHttp } from '../../test-support/fake-signal.mjs';

const signal = await fakeSignal();
const settings = { ...testSettings(signal.url), GITHUB_WEBHOOK_SECRET: `gh-${'d'.repeat(32)}` };
const port = await freePort();
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, ...settings, PORT: String(port) },
  stdio: ['ignore', 'ignore', 'inherit'],
});
after(async () => { server.kill(); await signal.close(); });

const send = ({ id = randomUUID(), type = 'push', commit = 'abc', secret = settings.GITHUB_WEBHOOK_SECRET } = {}) => {
  const body = JSON.stringify({ after: commit, pusher: { email: 'canary-private@example.test' } });
  return fetch(`http://127.0.0.1:${port}/webhooks/github`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json', 'x-github-delivery': id, 'x-github-event': type,
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
    body,
  });
};
const finish = async (n) => { await signal.until(() => signal.ofKind('finish').length >= n); return signal.ofKind('finish')[n - 1]; };

test('GitHub webhooks', async (t) => {
  await waitForHttp(`http://127.0.0.1:${port}/healthz`);
  const id = randomUUID();

  await t.test('a push is reported with its delivery id and type', async () => {
    assert.equal((await send({ id })).status, 200);
    const done = await finish(1);
    assert.equal(done.outcome, 'processed');
    assert.equal(done.provider, 'github');
    const [verified] = signal.ofKind('verified');
    assert.deepEqual([verified.event_id, verified.event_type, verified.livemode], [id, 'push', null]);
  });
  await t.test('a redelivery with the same id is skipped', async () => {
    assert.equal((await send({ id })).status, 200);
    assert.equal((await finish(2)).outcome, 'skipped_duplicate');
  });
  await t.test('a failed write answers 500 and is reported', async () => {
    assert.equal((await send({ commit: 'fail' })).status, 500);
    const done = await finish(3);
    assert.deepEqual([done.outcome, done.steps[0].name, done.steps[0].ok], ['failed', 'record_push', false]);
  });
  await t.test('a wrong signature answers 401 and is reported as rejected', async () => {
    assert.equal((await send({ secret: 'wrong' })).status, 401);
    await signal.until(() => signal.ofKind('reject').length === 1);
  });
  await t.test('nothing private is sent', () => {
    assert.equal(signal.raw.join('').includes('canary-private'), false);
    assert.equal(signal.raw.join('').includes(settings.GITHUB_WEBHOOK_SECRET), false);
  });
});
