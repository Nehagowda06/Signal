// Demo "deploy bot": a GitHub webhook, an API route that calls an outside service, and buttons with mistakes made on purpose.
// Nothing is really deployed. The "outside service" is /api/partner in this same app.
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

export const SCENARIOS = ['push_ok', 'deploy_fails', 'twice', 'forged', 'route_broken', 'outside_changed'];

export function partner(request) {
  const changed = new URL(request.url).searchParams.has('changed');
  return Response.json(changed ? { price: '83.20' } : { rate: 83.2 });
}

export function health(request) {
  const broken = new URL(request.url).searchParams.has('broken');
  return Response.json({ ok: !broken }, { status: broken ? 500 : 200 });
}

export function createBot(monitor, env) {
  const secret = async () => env('GITHUB_WEBHOOK_SECRET') || hmacHex(env('SIGNAL_API_KEY') || 'not-connected', 'demo-github-webhook');

  async function verify(body, header) {
    if (!sameText(String(header ?? ''), `sha256=${await hmacHex(await secret(), body)}`)) throw new Error('signature verification failed');
    return JSON.parse(body);
  }

  const handle = monitor.webhook({ provider: 'github' }, async (ctx, body, headers) => {
    const payload = await ctx.verify(() => verify(body, headers.get('x-hub-signature-256')), {
      event: () => ({ event_id: headers.get('x-github-delivery'), event_type: headers.get('x-github-event'), livemode: null }),
    });
    await ctx.step('start_deploy', () => {
      if (payload.demo === 'deploy_fails') throw new Error('deploy service answered 503');
    });
  });

  const webhook = async (request) => {
    try {
      await handle(await request.text(), request.headers);
      return new Response('ok');
    } catch (error) {
      return new Response('failed', { status: /signature/.test(String(error?.message)) ? 401 : 500 });
    }
  };

  // Say what a good answer looks like; only key names are ever reported.
  const askPartner = (source) => monitor.fetch('exchange-rates', source, {}, { timeoutMs: 5000, expect: { shape: { rate: 'number' } } });

  const rates = monitor.route({ name: '/api/rates', shape: true }, async (request) => {
    const url = new URL(request.url);
    if (url.searchParams.has('broken')) return Response.json({ error: 'could not load rates' }, { status: 500 });
    const source = new URL('/api/partner', url);
    if (url.searchParams.has('changed')) source.searchParams.set('changed', '1');
    return Response.json(await (await askPartner(source)).json());
  });

  async function push(origin, id, mistake, key) {
    const body = JSON.stringify(mistake ? { demo: mistake } : {});
    const headers = { 'x-github-delivery': id, 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${await hmacHex(key, body)}` };
    return (await webhook(new Request(new URL('/api/github-webhook', origin), { method: 'POST', headers, body }))).status;
  }

  async function demo(request) {
    const url = new URL(request.url);
    const scenario = url.searchParams.get('scenario');
    if (request.method !== 'POST' || !SCENARIOS.includes(scenario)) return Response.json({ error: 'unknown request' }, { status: 400 });
    const asked = url.searchParams.get('id') ?? '';
    const id = /^[a-f0-9-]{36}$/.test(asked) ? asked : crypto.randomUUID();
    const before = monitor.stats().sent;
    const answers = [];
    if (scenario === 'route_broken' || scenario === 'outside_changed') {
      // One good answer first: Signal counts one unbroken run of wrong answers once, so without it a second click shows nothing.
      if (scenario === 'outside_changed') await askPartner(new URL('/api/partner', url));
      // Signal waits for a few in a row before it raises a problem, so one click makes several calls.
      const query = scenario === 'route_broken' ? 'broken=1' : 'changed=1';
      for (let i = 0; i < 4; i += 1) answers.push((await rates(new Request(new URL(`/api/rates?${query}`, url)))).status);
    } else {
      const key = scenario === 'forged' ? 'not-the-real-secret' : await secret();
      const mistake = scenario === 'deploy_fails' ? scenario : null;
      answers.push(await push(url, id, mistake, key));
      if (scenario === 'twice') answers.push(await push(url, id, mistake, key));
    }
    await monitor.flush();
    const { enabled, sent } = monitor.stats();
    return Response.json({ id, answers, signal: !enabled ? 'off' : sent > before ? 'received' : 'not received' });
  }

  return { webhook, rates, demo };
}
