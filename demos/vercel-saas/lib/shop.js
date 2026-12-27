// Demo "Pro plan" shop: one Stripe webhook, plus a button handler that plays Stripe's part, with mistakes made on purpose.
// The database is pretend. Nothing here charges anyone.
const encoder = new TextEncoder();

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text))), (b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const SCENARIOS = ['ok', 'not_upgraded', 'database_down', 'twice', 'forged', 'missing_setting'];

export function createShop(monitor, env) {
  // Real Stripe test events: set STRIPE_WEBHOOK_SECRET. Without it the demo signs its own, with a secret made from the Signal key.
  const secret = async () => env('STRIPE_WEBHOOK_SECRET') || hmacHex(env('SIGNAL_API_KEY') || 'not-connected', 'demo-stripe-webhook');

  async function verify(body, header) {
    const fields = String(header ?? '').split(',').map((part) => part.split('='));
    const at = fields.find(([name]) => name === 't')?.[1];
    const expected = await hmacHex(await secret(), `${at}.${body}`);
    const signed = fields.some(([name, value]) => name === 'v1' && sameText(value ?? '', expected));
    if (!signed || !(Math.abs(Date.now() / 1000 - Number(at)) <= 300)) throw new Error('No signatures found matching the expected signature');
    return JSON.parse(body);
  }

  const handle = monitor.edge({ provider: 'stripe' }, async (request, ctx) => {
    const body = await request.text(); // raw body first, then verify
    let event;
    try {
      event = await ctx.verify(() => verify(body, request.headers.get('stripe-signature')));
    } catch {
      return new Response('bad signature', { status: 400 });
    }
    const mistake = event.data?.object?.metadata?.demo;
    if (mistake === 'missing_setting') {
      // Set before this deploy, gone after it. Signal counts one unbroken gap once, so without the first report a second click shows nothing.
      await monitor.requireEnv(['RECEIPT_EMAIL_API_KEY'], () => 'set');
      await monitor.flush();
      await monitor.requireEnv(['RECEIPT_EMAIL_API_KEY'], env);
    }
    if (mistake === 'database_down') await ctx.step('apply_payment', () => { throw new Error('connection to the database timed out'); });
    // A write that changes no row is not an error in most database libraries. That is the trap.
    const rows = mistake === 'not_upgraded' ? [] : [{ plan: 'pro' }];
    ctx.db('apply_payment', { data: rows, error: null, status: 200 }, { expectRows: 1 });
    return new Response('ok');
  });

  // A thrown mistake answers 500, which is what makes Stripe try again.
  const webhook = async (request) => {
    try {
      return await handle(request);
    } catch {
      return new Response('server error', { status: 500 });
    }
  };

  async function send(origin, id, mistake, key) {
    const at = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id, type: 'checkout.session.completed', livemode: false, created: at,
      data: { object: { id: `cs_${id}`, object: 'checkout.session', metadata: mistake ? { demo: mistake } : {} } } });
    const headers = { 'stripe-signature': `t=${at},v1=${await hmacHex(key, `${at}.${body}`)}` };
    return (await webhook(new Request(new URL('/api/stripe-webhook', origin), { method: 'POST', headers, body }))).status;
  }

  async function demo(request) {
    const url = new URL(request.url);
    const scenario = url.searchParams.get('scenario');
    if (request.method !== 'POST' || !SCENARIOS.includes(scenario)) return Response.json({ error: 'unknown request' }, { status: 400 });
    // The same id again is how Stripe retries: an earlier failure is then marked as fixed.
    const asked = url.searchParams.get('id') ?? '';
    const id = /^evt_demo_[a-f0-9]{16}$/.test(asked) ? asked : `evt_demo_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const mistake = ['not_upgraded', 'database_down', 'missing_setting'].includes(scenario) ? scenario : null;
    const key = scenario === 'forged' ? 'not-the-real-secret' : await secret();
    const before = monitor.stats().sent;
    const answers = [await send(url, id, mistake, key)];
    if (scenario === 'twice') answers.push(await send(url, id, mistake, key));
    await monitor.flush();
    const { enabled, sent } = monitor.stats();
    return Response.json({ id, answers, signal: !enabled ? 'off' : sent > before ? 'received' : 'not received' });
  }

  return { webhook, demo };
}
