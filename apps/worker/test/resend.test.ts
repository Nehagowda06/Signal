import { describe, expect, it } from 'vitest';
import { EmailSendError } from '@signal/shared';
import { createResendSender } from '../src/alerts/resend';
import { CircuitBreaker } from '../src/alerts/breaker';

const KEY = ['re', 'CANARYKEY1234567890abcdef'].join('_');
const ADDR = 'canary.person@example.com';
const msg = { to: ADDR, subject: 'S', text: 'T', html: '<p>T</p>', headers: { 'List-Unsubscribe': '<https://x.test/u>' }, idempotencyKey: 'outbox-1' };

type Call = { url: string; init: RequestInit };
function sender(respond: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    const c = { url, init };
    calls.push(c);
    return Promise.resolve(respond(c));
  }) as unknown as typeof fetch;
  return { calls, s: createResendSender({ apiUrl: 'https://api.resend.test', apiKey: KEY, from: 'Signal Alerts <alerts@example.test>', timeoutMs: 500, fetchImpl }) };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

describe('resend sender', () => {
  it('POSTs the documented body with bearer key + idempotency key; returns the provider id', async () => {
    const { calls, s } = sender(() => json(200, { id: 'abc-123' }));
    expect(await s.send(msg)).toEqual({ providerId: 'abc-123' });
    const [c] = calls;
    expect(c?.url).toBe('https://api.resend.test/emails');
    expect(c?.init.method).toBe('POST');
    const h = c?.init.headers as Record<string, string>;
    expect(h.authorization).toBe(`Bearer ${KEY}`);
    expect(h['idempotency-key']).toBe('outbox-1');
    expect(JSON.parse(c?.init.body as string)).toEqual({
      from: 'Signal Alerts <alerts@example.test>', to: [ADDR], subject: 'S', text: 'T', html: '<p>T</p>', headers: { 'List-Unsubscribe': '<https://x.test/u>' },
    });
    expect(c?.init.redirect).toBe('error');
  });

  it('2xx with unreadable body = accepted (no id)', async () => {
    const { s } = sender(() => new Response('<html>', { status: 200 }));
    expect(await s.send(msg)).toEqual({ providerId: null });
  });

  it.each([
    [429, 'rate_limited'], [500, 'transient'], [503, 'transient'], [401, 'transient'], [403, 'transient'], [408, 'transient'], [409, 'transient'],
    [400, 'permanent'], [422, 'permanent'], [404, 'permanent'],
  ] as const)('status %i → %s', async (status, failure) => {
    const { s } = sender(() => json(status, { message: `bad ${ADDR} ${KEY}` }, status === 429 ? { 'retry-after': '30' } : {}));
    const err = await s.send(msg).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmailSendError);
    expect((err as EmailSendError).failure).toBe(failure);
    if (status === 429) expect((err as EmailSendError).retryAfterMs).toBe(30_000);
  });

  it('errors never contain the key, the address or the provider body', async () => {
    for (const respond of [() => json(500, { message: `${KEY} ${ADDR}` }), () => json(422, { message: `${KEY} ${ADDR}` })]) {
      const { s } = sender(respond);
      const err = (await s.send(msg).catch((e: unknown) => e)) as Error;
      expect(`${err.name} ${err.message} ${JSON.stringify(err)}`).not.toMatch(/CANARY|canary/);
    }
  });

  it('Retry-After is clamped; garbage values are ignored', async () => {
    const a = sender(() => json(429, {}, { 'retry-after': '999999' }));
    expect(((await a.s.send(msg).catch((e: unknown) => e)) as EmailSendError).retryAfterMs).toBe(3_600_000);
    const b = sender(() => json(429, {}, { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }));
    expect(((await b.s.send(msg).catch((e: unknown) => e)) as EmailSendError).retryAfterMs).toBeUndefined();
  });

  it('network failure and timeout → transient with fixed text', async () => {
    const net = createResendSender({ apiUrl: 'https://x.test', apiKey: KEY, from: 'a <a@b.test>', timeoutMs: 100, fetchImpl: () => Promise.reject(new TypeError(`fetch failed ${ADDR}`)) });
    const e1 = (await net.send(msg).catch((e: unknown) => e)) as EmailSendError;
    expect([e1.failure, e1.message]).toEqual(['transient', 'email provider unreachable']);
    const slow = createResendSender({
      apiUrl: 'https://x.test', apiKey: KEY, from: 'a <a@b.test>', timeoutMs: 30,
      fetchImpl: ((_u: string, init: RequestInit) => new Promise((_r, rej) => { init.signal?.addEventListener('abort', () => { rej(init.signal?.reason as Error); }); })) as unknown as typeof fetch,
    });
    const e2 = (await slow.send(msg).catch((e: unknown) => e)) as EmailSendError;
    expect([e2.failure, e2.message]).toEqual(['transient', 'email provider timeout']);
  });

  it('a huge reply is cut off, not buffered', async () => {
    const big = new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(32 * 1024).fill(97)); } }), { status: 500 });
    const { s } = sender(() => big);
    const err = (await s.send(msg).catch((e: unknown) => e)) as EmailSendError;
    expect(err.failure).toBe('transient');
  });
});

describe('circuit breaker', () => {
  it('closed → open after N consecutive failures → one probe after the window → closes on success', () => {
    const b = new CircuitBreaker(3, 60_000);
    for (let i = 0; i < 2; i++) {
      expect(b.tryAcquire(0).allowed).toBe(true);
      b.failure(0);
    }
    b.success(); // resets the streak
    for (let i = 0; i < 3; i++) {
      expect(b.tryAcquire(1000).allowed).toBe(true);
      b.failure(1000);
    }
    expect(b.tryAcquire(2000)).toEqual({ allowed: false, until: 61_000 });
    expect(b.tryAcquire(61_000)).toEqual({ allowed: true }); // the probe
    expect(b.tryAcquire(61_001)).toMatchObject({ allowed: false }); // others wait for the probe
    b.failure(61_100);
    expect(b.tryAcquire(61_200)).toEqual({ allowed: false, until: 121_100 });
    expect(b.tryAcquire(121_100)).toEqual({ allowed: true });
    b.success();
    expect(b.isOpen).toBe(false);
    expect(b.tryAcquire(121_101)).toEqual({ allowed: true });
  });

  it('release() (neutral outcome) frees the probe slot without changing health', () => {
    const b = new CircuitBreaker(1, 10);
    b.failure(0);
    expect(b.tryAcquire(10)).toEqual({ allowed: true });
    b.release();
    expect(b.tryAcquire(11)).toEqual({ allowed: true });
  });
});
