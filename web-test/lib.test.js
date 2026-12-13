import { describe, expect, it } from 'vitest';
import { createMonitor } from '../packages/sdk/src/index';
import { INCIDENT_KINDS } from '../packages/shared/src/detect';
import { createApi } from '../src/lib/api-client';
import { monitorLabel, RULE_TEXT } from '../src/lib/format';
import { createRequest } from '../src/lib/http';
import { bodyOf, EMPTY_MONITOR, formOf, parseStatuses } from '../src/lib/monitorForm';
import { CHECK_SNIPPET, installPrompt, RESEND_SNIPPET, SNIPPETS, STEP_NAMES } from '../src/lib/snippets';
import { resendEvent } from '../packages/sdk/src/index';
import { STARTER_STEP_RULES } from '../packages/shared/src/step-rules';

function fake(response) {
  const calls = [];
  let unauthorized = 0;
  const request = createRequest({
    baseUrl: 'http://api.test', getToken: async () => 'tok', onUnauthorized: () => { unauthorized += 1; },
    fetchImpl: async (url, init) => { calls.push({ url, init }); if (response instanceof Error) throw response; return response.clone(); },
  });
  return { request, calls, unauthorized: () => unauthorized };
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('request layer', () => {
  it('bearer token, no cookies, no redirects, empty query values left out', async () => {
    const { request, calls } = fake(json(200, { items: [] }));
    await createApi(request).listDeliveries({ projectId: 'p/../x', env: 'test', query: { limit: 5, provider: '', cursor: undefined, synthetic: true } });
    expect(calls[0].url).toBe('http://api.test/v1/projects/p%2F..%2Fx/environments/test/deliveries?limit=5&synthetic=true');
    expect(calls[0].init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error', cache: 'no-store', headers: { authorization: 'Bearer tok' } });
  });

  it('API error → stable code + request id; only a 401 ends the session', async () => {
    const limited = fake(json(409, { error: { code: 'limit_reached', message: 'Limit reached', request_id: 'req-1' } }));
    await expect(limited.request('POST', '/v1/projects', { body: { name: 'a' } })).rejects.toMatchObject({ status: 409, code: 'limit_reached', requestId: 'req-1' });
    expect(limited.unauthorized()).toBe(0);
    const expired = fake(json(401, { error: { code: 'unauthorized', message: 'no' } }));
    await expect(expired.request('GET', '/v1/me')).rejects.toMatchObject({ status: 401 });
    expect(expired.unauthorized()).toBe(1);
  });

  it('204 → null; unreachable server and non-JSON reply → readable errors without internals', async () => {
    await expect(fake(new Response(null, { status: 204 })).request('DELETE', '/x')).resolves.toBeNull();
    await expect(fake(new TypeError('getaddrinfo ENOTFOUND secret-host')).request('GET', '/x')).rejects.toMatchObject({ code: 'network_error', message: expect.not.stringContaining('secret-host') });
    await expect(fake(new Response('<html>', { status: 502 })).request('GET', '/x')).rejects.toMatchObject({ status: 502, code: 'bad_response' });
    await expect(fake(new Response('<html>', { status: 200 })).request('GET', '/x')).rejects.toMatchObject({ code: 'bad_response' });
  });
});

describe('monitor form', () => {
  it('statuses: codes and ranges; junk refused', () => {
    expect(parseStatuses('200-299, 301')).toEqual([[200, 299], 301]);
    expect(() => parseStatuses('2xx')).toThrow('Expected status');
  });

  it('round trip: typed value, optional fields, several assertions kept untouched', () => {
    const body = bodyOf({ ...EMPTY_MONITOR, name: ' a ', url: 'https://x.test/h', path: 'ok', op: 'eq', value: 'true', latency: '900' }, false);
    expect(body).toMatchObject({ name: 'a', intervalSeconds: 300, latencyThresholdMs: 900, assertions: [{ path: 'ok', op: 'eq', value: true }] });
    expect(bodyOf({ ...EMPTY_MONITOR, name: 'a', url: 'u' }, false)).toMatchObject({ assertions: [], latencyThresholdMs: null });
    const stored = { name: 'a', url: 'u', intervalSeconds: 60, expectedStatus: [{ from: 200, to: 200 }], latencyThresholdMs: null, assertions: [{ path: 'a', op: 'exists' }, { path: 'b', op: 'exists' }] };
    expect(bodyOf(formOf(stored), true)).not.toHaveProperty('assertions');
  });
});

describe('install snippets use only what the SDK really has', () => {
  const names = (text, object) => [...new Set([...text.matchAll(new RegExp(`\\b${object}\\.(\\w+)`, 'g'))].map(match => match[1]))];

  it('monitor.* and ctx.* calls exist; no key literal', async () => {
    let context;
    const monitor = createMonitor({
      apiKey: `sig_test_${'a'.repeat(43)}`, ingestUrl: 'http://localhost:9', delivery: 'background', onWarn: () => {},
      internals: { fetch: async () => new Response('{}', { status: 202 }) },
    });
    await monitor.webhook({ provider: 'stripe' }, async ctx => { context = ctx; })();
    await monitor.close();
    const all = [...Object.values(SNIPPETS).map(item => item.code), CHECK_SNIPPET].join('\n');
    for (const name of names(all, 'monitor')) expect(monitor, `monitor.${name}`).toHaveProperty(name);
    for (const name of names(all, 'ctx')) expect(context, `ctx.${name}`).toHaveProperty(name);
    expect(names(all, 'ctx')).toEqual(expect.arrayContaining(['verify', 'step']));
    expect(all).toContain('createMonitor({ getEnv');
    expect(`${all}${installPrompt('supabase', 'lovable')}`).not.toMatch(/sig_(test|live)_/);
  });
});

describe('step names in pasted code switch rules on', () => {
  const starters = [...new Set(STARTER_STEP_RULES.flatMap(rule => rule.steps))].sort();

  it('the listed names are exactly the ones Signal knows', () => {
    expect([...STEP_NAMES].sort()).toEqual(starters);
  });
  it('every snippet and prompt uses only those names', () => {
    for (const [workflow, snippet] of Object.entries(SNIPPETS)) {
      const used = [...snippet.code.matchAll(/ctx\.(?:step|db)\('([^']+)'/g)].map(match => match[1]);
      expect(used.length, workflow).toBeGreaterThan(0);
      for (const name of used) expect(starters, workflow).toContain(name);
      for (const name of starters) expect(installPrompt(workflow, 'lovable'), workflow).toContain(name);
    }
  });
  it('the Stripe example function uses only those names', async () => {
    const source = (await import('../examples/supabase-stripe/supabase/functions/stripe-webhook/index.ts?raw')).default;
    const used = [...source.matchAll(/step: '([^']+)'/g)].map(match => match[1]);
    expect(used.length).toBe(7);
    for (const name of used) expect(starters).toContain(name);
  });
});

describe('Resend install snippet', () => {
  it('uses only what the SDK really has, and the step name Signal knows', async () => {
    let context;
    const monitor = createMonitor({
      apiKey: `sig_test_${'a'.repeat(43)}`, ingestUrl: 'http://localhost:9', delivery: 'background', onWarn: () => {},
      internals: { fetch: async () => new Response('{}', { status: 202 }) },
    });
    await monitor.webhook({ provider: 'resend' }, async ctx => { context = ctx; })();
    await monitor.close();
    const used = [...RESEND_SNIPPET.code.matchAll(/\bctx\.(\w+)/g)].map(match => match[1]);
    expect([...new Set(used)].sort()).toEqual(['db', 'verify']);
    for (const name of used) expect(context).toHaveProperty(name);
    expect(typeof resendEvent).toBe('function');
    expect(STEP_NAMES).toContain(RESEND_SNIPPET.code.match(/ctx\.db\('([^']+)'/)[1]);
    expect(RESEND_SNIPPET.code).not.toMatch(/sig_(test|live)_|whsec_|re_[A-Za-z0-9]{8}/);
  });
});

describe('alert rules', () => {
  it('every kind the backend can send has a description, and no other', () => {
    expect(Object.keys(RULE_TEXT).sort()).toEqual([...INCIDENT_KINDS].sort());
  });
});

describe('monitor status wording', () => {
  const monitor = { enabled: true, state: 'unknown', lastCheckedAt: null };
  it('says Not checked only before the first run, and Pending until enough runs agree', () => {
    expect(monitorLabel(monitor)).toBe('Not checked');
    expect(monitorLabel({ ...monitor, lastCheckedAt: '2026-12-13T12:00:00.000Z' })).toBe('Pending');
  });
  it('keeps Paused, Operational and Degraded', () => {
    expect(monitorLabel({ ...monitor, enabled: false })).toBe('Paused');
    expect(monitorLabel({ ...monitor, state: 'up' })).toBe('Operational');
    expect(monitorLabel({ ...monitor, state: 'down' })).toBe('Degraded');
  });
});
