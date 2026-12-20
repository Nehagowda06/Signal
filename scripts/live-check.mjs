// Sends one of each SDK-reported fault to a running Signal, to check the whole path after a deploy.
// Nothing real is touched: made-up events, `test` keys only. The key stays in your terminal.
//   pnpm --dir packages/sdk build
//   $env:SIGNAL_INGEST_URL = "<ingest address>"; $env:SIGNAL_API_KEY = Read-Host "Test key"
//   node scripts/live-check.mjs
/* global Request, Response, setTimeout */
import { randomUUID } from 'node:crypto';
import { createMonitor } from '../packages/sdk/dist/signal-sdk.mjs';

const { SIGNAL_API_KEY: apiKey, SIGNAL_INGEST_URL: ingestUrl } = process.env;
if (!apiKey || !ingestUrl) {
  console.error('Set SIGNAL_API_KEY (a test key) and SIGNAL_INGEST_URL first.');
  process.exit(1);
}
// An ordinary web page: stands for an outside API that answers with HTML.
const OUTSIDE = 'https://example.com/';

const monitors = [];
const sdk = (over = {}) => {
  const monitor = createMonitor({ apiKey, ingestUrl, delivery: 'await', ...over });
  monitors.push(monitor);
  return monitor;
};
const request = (path, method = 'GET') => new Request(`https://app.example.com${path}`, { method });
const expectThrow = (promise) => promise.then(() => undefined, () => undefined);

const app = sdk({ deployEnv: 'production', timeouts: { earlyStartMs: 0 } });
const ping = await app.ping();
if (!ping.ok || ping.environment !== 'test') {
  console.error(ping.ok ? 'This is a live key. Use a test key.' : `Cannot reach Signal with this key: ${ping.error}`);
  process.exit(1);
}

console.log('Webhooks: one processed, one failed, one bad signature');
const stripe = app.webhook({ provider: 'stripe' }, async (ctx, outcome) => {
  ctx.verify(() => { if (outcome === 'bad-signature') throw new Error('bad signature'); },
    { event: () => ({ event_id: `evt_${randomUUID()}`, event_type: 'invoice.paid' }) });
  await ctx.step('apply_payment', () => { if (outcome === 'fail') throw new Error('simulated write failure'); });
});
await stripe('ok');
await expectThrow(stripe('fail'));
await expectThrow(stripe('bad-signature'));

console.log('GitHub webhook that calls out without a time limit');
const github = app.webhook({ provider: 'github' }, async (ctx) => {
  ctx.verify(() => undefined, { event: () => ({ event_id: randomUUID(), event_type: 'ping' }) });
  await ctx.fetch('notify', OUTSIDE);
});
await expectThrow(github());

console.log('API routes: failing, slow, never finishing, refused sign-ins, changing error shapes');
const failing = app.route({ name: '/api/pay' }, () => { throw new TypeError('simulated route error'); });
const slow = app.route({ name: '/api/slow', maxDurationSeconds: 1 }, () => new Promise((done) => setTimeout(() => done(new Response('ok')), 900)));
const hang = app.route({ name: '/api/hang', maxDurationSeconds: 1 }, () => new Promise(() => undefined));
const me = app.route({ name: '/api/me' }, () => Response.json({ error: 'no session' }, { status: 401 }));
let turn = 0;
const profile = app.route({ name: '/api/profile', shape: true }, () => Response.json(turn++ % 2 === 0 ? { error: 'a' } : { message: 'b', code: 1 }, { status: 400 }));
for (let i = 0; i < 4; i++) await expectThrow(failing(request('/api/pay', 'POST')));
await Promise.all([slow(request('/api/slow')), slow(request('/api/slow'))]);
void hang(request('/api/hang')); // stands for a function the platform kills: only its start arrives
for (let i = 0; i < 12; i++) await me(request('/api/me'));
for (let i = 0; i < 6; i++) await profile(request('/api/profile'));

console.log('Outside API answering with a web page');
const outbound = sdk();
for (let i = 0; i < 2; i++) await expectThrow(outbound.fetch('rates', OUTSIDE, undefined, { expect: { contentType: 'json' } }));

console.log('Settings: missing in production, set in preview, localhost address');
await app.checkConfig({ env: ['STRIPE_SECRET_KEY'], urls: { APP_URL: 'http://localhost:3000' } }, () => undefined);
await sdk({ deployEnv: 'preview' }).checkConfig({ env: ['STRIPE_SECRET_KEY'] }, () => 'set');

let sent = 0;
let lost = 0;
for (const monitor of monitors) {
  await monitor.flush();
  const stats = monitor.stats();
  sent += stats.sent;
  lost += stats.dropped + stats.rejected;
  if (stats.lastErrorCode) console.log(`last error: ${stats.lastErrorCode}`);
}
console.log(`Done: ${sent} records accepted, ${lost} lost or refused. Incidents appear within a few minutes (Test environment).`);
process.exit(lost === 0 ? 0 : 1);
