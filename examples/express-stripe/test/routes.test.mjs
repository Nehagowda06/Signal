// monitor.express() inside a real Express server: every way a request can end, reported once and answered unchanged.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { after, test } from 'node:test';
import { createMonitor } from '@signal-sdk/monitor';
import express from 'express';
import { fakeSignal, testSettings } from '../../test-support/fake-signal.mjs';

const signal = await fakeSignal();
const settings = testSettings(signal.url);
const monitor = createMonitor({ getEnv: (name) => settings[name] });

const app = express();
app.use(monitor.express({ shape: true })); // BEFORE the routes
const orders = express.Router();
orders.get('/:id', (req, res) => { res.json({ id: req.params.id }); });
app.use('/orders', orders);
app.get('/throws', () => { throw new Error('canary-error'); });
app.get('/rejects', async () => { throw new Error('canary-error'); });
app.get('/next', (_req, _res, next) => { next(new Error('canary-error')); });
app.get('/me', (_req, res) => { res.status(401).json({ error: 'canary-answer' }); });
app.get('/stream', (_req, res) => { res.write('one '); setTimeout(() => res.end('two'), 20); });
app.get('/hangs', () => {});
app.use((_error, _req, res, _next) => { res.status(500).json({ error: 'failed' }); }); // the app's own error handler, last
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
after(async () => { await monitor.close(); server.closeAllConnections(); server.close(); await signal.close(); });

const ended = (route) => signal.ofKind('request').filter((r) => r.phase === 'end' && r.route === route);
const once = async (route) => {
  await signal.until(() => ended(route).length > 0);
  assert.equal(ended(route).length, 1);
  return ended(route)[0];
};

test('a mounted router is reported by its full template, never the real path', async () => {
  const res = await fetch(`${base}/orders/canary-order?token=canary-token`);
  assert.deepEqual([res.status, await res.json()], [200, { id: 'canary-order' }]);
  assert.equal((await once('/orders/:id')).status, 200);
});

for (const route of ['/throws', '/rejects', '/next']) {
  test(`${route}: the app's own error handler answers, and the failure is reported once`, async () => {
    const res = await fetch(base + route);
    assert.deepEqual([res.status, await res.json()], [500, { error: 'failed' }]);
    assert.equal((await once(route)).status, 500);
  });
}

test('a refused sign-in and a streamed answer pass through unchanged', async () => {
  assert.equal((await fetch(`${base}/me`)).status, 401);
  assert.equal((await once('/me')).status, 401);
  assert.equal(await (await fetch(`${base}/stream`)).text(), 'one two');
  assert.equal((await once('/stream')).status, 200);
});

test('a caller who leaves early is not counted as a failure of the app', async () => {
  const call = request(`${base}/hangs`);
  call.on('error', () => {}); // expected: this side hangs up
  call.end();
  setTimeout(() => call.destroy(), 100);
  assert.equal((await once('/hangs')).status, 499);
});

test('an unknown address is not sent as typed, and nothing private leaves the app', async () => {
  assert.equal((await fetch(`${base}/canary-unknown-path`)).status, 404);
  await signal.until(() => signal.ofKind('request').some((r) => r.status === 404));
  assert.doesNotMatch(signal.raw.join('\n'), /canary/);
});
