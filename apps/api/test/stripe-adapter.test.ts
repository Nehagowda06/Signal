import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMonitor } from '../../../packages/sdk/src';
import { createTestIngest, type TestIngest } from './test-ingest';

// P2.2 Stripe adapter, end to end: Stripe's own library signs and verifies each fixture, the SDK reports it, the real
// ingest API stores it. Only the allowed event fields may leave the handler; planted customer data must appear nowhere.
// Two fixtures come from real test-mode events, six from the docs (see fixtures/stripe/README.md).
const TYPES = [
  'checkout.session.completed', 'invoice.paid', 'invoice.payment_failed', 'customer.subscription.created',
  'customer.subscription.updated', 'customer.subscription.deleted', 'payment_intent.succeeded', 'charge.refunded',
];
const CANARY = /canary|987654321/i;
const SECRET = ['whsec', 'test', 'x'.repeat(24)].join('_');
const stripe = new Stripe('unused'); // no API call is made: only its webhook helpers

interface Event { id: string; type: string; livemode: boolean; created: number; api_version: string; data: { object: { object: string; id: string } } }
const fixture = (type: string): { raw: string; event: Event } => {
  const raw = readFileSync(join(import.meta.dirname, 'fixtures/stripe', `${type}.json`), 'utf8');
  return { raw, event: JSON.parse(raw) as Event };
};
const request = (body: string, header: string): Request => new Request('https://shop.example/hook', { method: 'POST', body, headers: { 'stripe-signature': header } });
const sign = (payload: string, extra: { secret?: string; timestamp?: number } = {}): string => stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET, ...extra });

let ingest: TestIngest;
const realFetch = globalThis.fetch;
const sent: string[] = [];
beforeAll(async () => {
  ingest = await createTestIngest();
  globalThis.fetch = (input, init) => {
    if (typeof init?.body === 'string') sent.push(init.body);
    return realFetch(input, init);
  };
}, 120_000);
afterAll(async () => {
  globalThis.fetch = realFetch;
  await ingest.close();
});
beforeEach(() => { sent.length = 0; });

const records = (): Record<string, unknown>[] => sent.flatMap((b) => (JSON.parse(b) as { records: Record<string, unknown>[] }).records);

/** A handler the way a customer writes it: raw body, async verification (the only kind Deno supports). */
function handler(body: (req: Request) => Promise<unknown> = (req) => req.text()): (req: Request) => Promise<Response> {
  const monitor = createMonitor({ apiKey: ingest.key, ingestUrl: ingest.apiUrl, delivery: 'await' });
  return monitor.webhook({ provider: 'stripe' }, async (ctx, req: Request) => {
    const payload = await body(req);
    await ctx.verify(() => stripe.webhooks.constructEventAsync(payload as string, req.headers.get('stripe-signature') ?? '', SECRET, undefined, Stripe.createSubtleCryptoProvider()));
    return new Response('ok');
  });
}

describe('Stripe adapter', () => {
  it.each(TYPES)('%s: only the allowed fields of the verified event are sent and stored', async (type) => {
    const { raw, event } = fixture(type);
    expect(raw).toMatch(CANARY); // the planted data is really in the input
    expect((await handler()(request(raw, sign(raw)))).status).toBe(200);

    const verified = records().filter((r) => r.kind === 'verified');
    expect(verified).toHaveLength(1);
    expect(verified[0]).toEqual({
      kind: 'verified', delivery_id: expect.any(String) as string, provider: 'stripe', event_id: event.id, event_type: type, livemode: false,
      object_type: event.data.object.object, object_id: event.data.object.id, provider_created: event.created, api_version: event.api_version,
    });
    expect(sent.join('')).not.toMatch(CANARY);

    const stored = { event_type: type, livemode: false, object_type: event.data.object.object, object_id: event.data.object.id, api_version: event.api_version, provider_created_at: new Date(event.created * 1000) };
    const [delivery] = await ingest.q('SELECT * FROM deliveries WHERE event_id = $1', [event.id]);
    expect(delivery).toMatchObject({ ...stored, signature: 'valid', outcome: 'processed' });
    const [row] = await ingest.q('SELECT * FROM events WHERE event_id = $1', [event.id]);
    expect(row).toMatchObject(stored);
    expect(JSON.stringify([delivery, row])).not.toMatch(CANARY);
  });

  const { raw } = fixture('invoice.paid');
  const rejected: [string, string, string, ((req: Request) => Promise<unknown>) | undefined, string | null][] = [
    ['wrong signing secret', raw, sign(raw, { secret: `${SECRET}y` }), undefined, null],
    ['body changed after signing', raw.replace('"paid"', '"open"'), sign(raw), undefined, null],
    ['no signature header', raw, '', undefined, 'sig_missing_header'],
    ['body parsed before verification', raw, sign(raw), async (req) => req.json(), 'sig_body_not_raw'],
    ['signature older than the tolerance', raw, sign(raw, { timestamp: Math.floor(Date.now() / 1000) - 3600 }), undefined, 'sig_timestamp_tolerance'],
  ];

  it.each(rejected)('%s → rejected with the right reason, error identity kept, no event identity sent', async (_name, body, header, parse, reason) => {
    await expect(handler(parse)(request(body, header))).rejects.toBeInstanceOf(Error);
    const reject = records().filter((r) => r.kind === 'reject');
    expect(reject).toHaveLength(1);
    if (reason === null) expect(reject[0]?.reason).not.toMatch(/^sig_/); // plain "did not match"
    else expect(reject[0]?.reason).toBe(reason);
    expect(records().some((r) => r.kind === 'verified')).toBe(false);
    expect(sent.join('')).not.toMatch(CANARY);
  });
});
