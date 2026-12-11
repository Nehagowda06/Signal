// Runs INSIDE each runtime (Node 20/22/24, Deno, Bun). Plain ESM, no Node-only APIs beyond argv/exit fallbacks.
const args = globalThis.Deno ? globalThis.Deno.args : globalThis.process.argv.slice(2);
const [sdkUrl, ingestUrl, key] = args;
const { createMonitor, VERSION } = await import(sdkUrl);

const out = { version: VERSION };
const m = createMonitor({ apiKey: key, ingestUrl, delivery: 'await', onWarn: (w) => (out.warn = w) });
out.enabled = m.enabled;
out.ping = await m.ping();

const boom = new TypeError(`handler failed ${['sk', 'live', 'CANARY1234567890abcdefgh'].join('_')}`);
const ok = m.webhook({ provider: 'stripe' }, async (ctx, n) => {
  const ev = ctx.verify(() => ({ id: 'evt_rt', type: 'invoice.paid', livemode: false, data: { object: { object: 'invoice', id: 'in_1' } } }));
  await ctx.step('db_write', () => [1, 2]);
  const res = await ctx.fetch('self', `${ingestUrl}/v1/ping?x=secret`, { method: 'POST', body: '{}' }, { timeoutMs: 2000 });
  return { status: 200, id: ev.id, n, upstream: res.status };
});
out.result = await ok(7);
let caught;
try {
  await m.webhook({ provider: 'github' }, () => { throw boom; })();
} catch (e) { caught = e; }
out.identityOk = caught === boom;
out.testEvent = (await m.sendTestEvent()).ok;
out.stats = m.stats();
console.log(`RESULT ${JSON.stringify(out)}`);
