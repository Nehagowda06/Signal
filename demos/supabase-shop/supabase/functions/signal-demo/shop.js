// Demo shop for workflow A: a Stripe webhook and a Resend (email) webhook, plus a handler that plays both providers, with
// mistakes made on purpose. The database is pretend. Nothing is charged and no email is sent.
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

export const SCENARIOS = ['ok', 'not_upgraded', 'twice', 'forged', 'email_ok', 'email_not_saved'];

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type' };

export function createShop(monitor, env) {
  // Made from the Signal key, so there is no second secret to set up.
  const secret = (name) => hmacHex(env('SIGNAL_API_KEY') || 'not-connected', `demo-${name}-webhook`);

  async function verify(name, signedText, given) {
    if (!sameText(String(given ?? ''), await hmacHex(await secret(name), signedText))) throw new Error('signature verification failed');
  }

  const stripe = monitor.edge({ provider: 'stripe' }, async (request, ctx) => {
    const body = await request.text(); // raw body first, then verify
    let event;
    try {
      event = await ctx.verify(async () => {
        await verify('stripe', body, request.headers.get('demo-signature'));
        return JSON.parse(body);
      });
    } catch {
      return new Response('bad signature', { status: 400 });
    }
    // A write that changes no row is not an error in supabase-js. That is the trap.
    const rows = event.data.object.metadata.demo === 'not_upgraded' ? [] : [{ plan: 'pro' }];
    ctx.db('apply_payment', { data: rows, error: null, status: 200 }, { expectRows: 1 });
    return new Response('ok');
  });

  const resend = monitor.edge({ provider: 'resend' }, async (request, ctx) => {
    const body = await request.text();
    const id = request.headers.get('svix-id');
    let email;
    try {
      email = await ctx.verify(async () => {
        await verify('resend', body, request.headers.get('demo-signature'));
        return JSON.parse(body);
      }, { event: (verified) => ({ event_id: id, event_type: verified.type, object_type: 'email', object_id: verified.data.email_id }) });
    } catch {
      return new Response('bad signature', { status: 400 });
    }
    const rows = email.data.demo === 'email_not_saved' ? [] : [{ status: 'delivered' }];
    ctx.db('email_status_update', { data: rows, error: null, status: 200 }, { expectRows: 1 });
    return new Response('ok');
  });

  async function send(origin, scenario, id) {
    const isEmail = scenario.startsWith('email_');
    const body = JSON.stringify(isEmail
      ? { type: 'email.delivered', data: { email_id: `em_${id}`, demo: scenario } }
      : { id, type: 'checkout.session.completed', livemode: false, data: { object: { id: `cs_${id}`, object: 'checkout.session', metadata: { demo: scenario } } } });
    const key = scenario === 'forged' ? 'not-the-real-secret' : await secret(isEmail ? 'resend' : 'stripe');
    const headers = { 'demo-signature': await hmacHex(key, body), ...(isEmail ? { 'svix-id': id } : {}) };
    return (await (isEmail ? resend : stripe)(new Request(origin, { method: 'POST', headers, body }))).status;
  }

  return async function demo(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const scenario = new URL(request.url).searchParams.get('scenario');
    if (request.method !== 'POST' || !SCENARIOS.includes(scenario)) return Response.json({ error: 'unknown request' }, { status: 400, headers: CORS });
    const id = `evt_demo_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const before = monitor.stats().sent;
    const answers = [await send(request.url, scenario, id)];
    if (scenario === 'twice') answers.push(await send(request.url, scenario, id));
    await monitor.flush();
    const { enabled, sent } = monitor.stats();
    return Response.json({ id, answers, signal: !enabled ? 'off' : sent > before ? 'received' : 'not received' }, { headers: CORS });
  };
}
