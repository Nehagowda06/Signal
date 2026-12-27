// The demo apps (demos/): every button must still send Signal what its label promises. Real SDK, stand-in ingest address.
import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createShop as createSupabaseShop, SCENARIOS as SUPABASE } from '../demos/supabase-shop/supabase/functions/signal-demo/shop.js';
import { createBot, partner, SCENARIOS as BOT } from '../demos/node-bot/lib/bot.js';
import { createShop as createVercelShop, SCENARIOS as VERCEL } from '../demos/vercel-saas/lib/shop.js';
import { fakeSignal, testSettings } from '../examples/test-support/fake-signal.mjs';
import { createMonitor } from '../packages/sdk/src/index';

let signal;
let outside; // stands in for the bot's own /api/partner
let env;

beforeAll(async () => {
  signal = await fakeSignal();
  const settings = testSettings(signal.url);
  env = (name) => ({ SIGNAL_API_KEY: settings.SIGNAL_API_KEY, SIGNAL_INGEST_URL: settings.SIGNAL_INGEST_URL })[name];
  outside = createServer(async (req, res) => {
    const answer = partner(new Request(`http://local${req.url}`));
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
  });
  await new Promise((resolve) => outside.listen(0, '127.0.0.1', resolve));
});
afterAll(async () => { await signal.close(); await new Promise((resolve) => outside.close(resolve)); });

const monitorFor = (getEnv) => createMonitor({ getEnv, delivery: 'await', onWarn: () => {} });

/** Presses one button and returns the answer and what reached Signal because of it. */
async function press(demo, origin, scenario, id) {
  const from = signal.records.length;
  const res = await demo(new Request(`${origin}/api/demo?scenario=${scenario}${id ? `&id=${id}` : ''}`, { method: 'POST' }));
  const body = await res.json();
  const records = signal.records.slice(from);
  const of = (kind) => records.filter((record) => record.kind === kind);
  return { ...body, records, of, outcomes: of('finish').map((record) => record.outcome) };
}
const failedSteps = (result) => result.of('finish').flatMap((record) => record.steps ?? []).filter((step) => !step.ok).map((step) => step.name);

describe('demo B: Vercel + Stripe', () => {
  let shop;
  beforeAll(() => { shop = createVercelShop(monitorFor(env), env); });
  const run = (scenario, id) => press(shop.demo, 'http://demo.local', scenario, id);

  it('has these buttons', () => expect(VERCEL).toEqual(['ok', 'not_upgraded', 'database_down', 'twice', 'forged', 'missing_setting']));

  it('a payment is processed', async () => {
    const result = await run('ok');
    expect([result.answers, result.signal, result.outcomes, failedSteps(result)]).toEqual([[200], 'received', ['processed'], []]);
    expect(result.of('verified').map((record) => record.event_type)).toEqual(['checkout.session.completed']);
  });

  it('a write that changes no row answers 200 and is still reported', async () => {
    const result = await run('not_upgraded');
    expect(result.answers).toEqual([200]);
    expect(failedSteps(result)).toEqual(['apply_payment']);
  });

  it('a failed payment can be retried with the same event id', async () => {
    const failed = await run('database_down');
    expect([failed.answers, failed.outcomes]).toEqual([[500], ['failed']]);
    const retried = await run('ok', failed.id);
    expect([retried.answers, retried.outcomes]).toEqual([[200], ['processed']]);
    expect(retried.of('verified')[0].event_id).toBe(failed.id);
  });

  it('the same payment twice is processed twice', async () => {
    const result = await run('twice');
    expect(result.outcomes).toEqual(['processed', 'processed']);
    expect(new Set(result.of('verified').map((record) => record.event_id)).size).toBe(1);
  });

  it('a forgotten setting is named, never its value', async () => {
    const result = await run('missing_setting');
    expect(JSON.stringify(result.records)).toContain('RECEIPT_EMAIL_API_KEY');
  });

  it('a forgotten setting is a new problem on every click: set first, then missing', async () => {
    for (let click = 0; click < 2; click += 1) {
      const reports = (await run('missing_setting')).of('config');
      expect(reports.map((record) => [record.checked, record.missing])).toEqual([[['RECEIPT_EMAIL_API_KEY'], []], [['RECEIPT_EMAIL_API_KEY'], ['RECEIPT_EMAIL_API_KEY']]]);
    }
  });

  it('a fake message is refused', async () => {
    const result = await run('forged');
    expect([result.answers, result.of('reject').length, result.of('verified').length]).toEqual([[400], 1, 0]);
  });

  it('says so when Signal is not connected, and still runs', async () => {
    const off = createVercelShop(monitorFor(() => undefined), () => undefined);
    const result = await press(off.demo, 'http://demo.local', 'ok');
    expect([result.answers, result.signal]).toEqual([[200], 'off']);
  });
});

describe('demo C: Node + GitHub + outside API', () => {
  let bot;
  let origin;
  beforeAll(() => {
    bot = createBot(monitorFor(env), env);
    origin = `http://127.0.0.1:${outside.address().port}`;
  });
  const run = (scenario, id) => press(bot.demo, origin, scenario, id);

  it('has these buttons', () => expect(BOT).toEqual(['push_ok', 'deploy_fails', 'twice', 'forged', 'route_broken', 'outside_changed']));

  it('a push is processed', async () => {
    const result = await run('push_ok');
    expect([result.answers, result.outcomes]).toEqual([[200], ['processed']]);
    expect(result.of('verified').map((record) => record.event_type)).toEqual(['push']);
  });

  it('a failed deploy can be sent again with the same id', async () => {
    const failed = await run('deploy_fails');
    expect([failed.answers, failed.outcomes, failedSteps(failed)]).toEqual([[500], ['failed'], ['start_deploy']]);
    const retried = await run('push_ok', failed.id);
    expect([retried.outcomes, retried.of('verified')[0].event_id]).toEqual([['processed'], failed.id]);
  });

  it('the same push twice is processed twice', async () => {
    expect((await run('twice')).outcomes).toEqual(['processed', 'processed']);
  });

  it('a fake push is refused', async () => {
    const result = await run('forged');
    expect([result.answers, result.of('reject').length]).toEqual([[401], 1]);
  });

  it('a broken route is counted often enough to raise a problem', async () => {
    const result = await run('route_broken');
    expect(result.answers).toEqual([500, 500, 500, 500]);
    const ends = result.of('request').filter((record) => record.phase === 'end');
    expect(ends.map((record) => [record.route, record.status])).toEqual(Array(4).fill(['/api/rates', 500]));
  });

  it('an outside service that changes its answer is reported', async () => {
    const result = await run('outside_changed');
    expect(result.answers).toEqual([200, 200, 200, 200]);
    const calls = result.records.filter((record) => JSON.stringify(record).includes('exchange-rates'));
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(calls)).not.toContain('83.20');
  });

  it('a changed answer is a new problem on every click: one good answer, then wrong ones', async () => {
    for (let click = 0; click < 2; click += 1) {
      const checks = (await run('outside_changed')).of('expect').map((record) => record.result);
      expect(checks).toEqual(['match', ...Array(4).fill('mismatch')]);
    }
  });
});

describe('demo A: Supabase + Stripe + Resend', () => {
  let demo;
  beforeAll(() => { demo = createSupabaseShop(monitorFor(env), env); });
  const run = (scenario) => press(demo, 'http://demo.local', scenario);

  it('has these buttons', () => expect(SUPABASE).toEqual(['ok', 'not_upgraded', 'twice', 'forged', 'email_ok', 'email_not_saved']));

  it('payments: processed, not upgraded, and sent twice', async () => {
    expect((await run('ok')).outcomes).toEqual(['processed']);
    expect(failedSteps(await run('not_upgraded'))).toEqual(['apply_payment']);
    expect((await run('twice')).outcomes).toEqual(['processed', 'processed']);
  });

  it('emails: saved, and delivered but never saved', async () => {
    const saved = await run('email_ok');
    expect([saved.outcomes, failedSteps(saved)]).toEqual([['processed'], []]);
    expect(saved.of('verified').map((record) => record.event_type)).toEqual(['email.delivered']);
    expect(failedSteps(await run('email_not_saved'))).toEqual(['email_status_update']);
  });

  it('a fake message is refused', async () => {
    const result = await run('forged');
    expect([result.answers, result.of('reject').length]).toEqual([[400], 1]);
  });

  it('answers the browser check from another address', async () => {
    const res = await demo(new Request('http://demo.local/api/demo', { method: 'OPTIONS' }));
    expect([res.status, res.headers.get('access-control-allow-origin')]).toEqual([204, '*']);
  });
});
