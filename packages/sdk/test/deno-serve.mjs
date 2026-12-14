// Runs INSIDE Deno: the wrapped handler is served by Deno.serve, exactly as a Supabase Edge Function does.
const [sdkUrl, ingestUrl, apiKey] = globalThis.Deno.args;
const { createMonitor } = await import(sdkUrl);
const out = {};
// The second monitor has no key, so it is a pure pass-through: serving must work there too.
for (const [name, options] of [['monitored', { apiKey, ingestUrl }], ['passthrough', {}]]) {
  const handler = createMonitor(options).webhook({ provider: 'stripe' }, async (_ctx, request) => new globalThis.Response(await request.text()));
  const server = globalThis.Deno.serve({ port: 0, onListen() {} }, handler);
  const reply = await globalThis.fetch(`http://127.0.0.1:${server.addr.port}/`, { method: 'POST', body: 'raw-body' });
  out[name] = [reply.status, await reply.text()];
  await server.shutdown();
}
console.log(`RESULT ${JSON.stringify(out)}`);
