import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resendEvent } from '../src';
import { monitorFor, ofKind, startStub, type Stub } from './helpers';

// P2.7: Resend event identity = svix-id header + payload type / created_at / data.email_id. Nothing else is read.
const payload = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'email.delivered',
  created_at: '2026-02-22T23:41:12.126Z',
  data: { email_id: '56761188-7520-42d8-8898-ff6fc54ce618', from: 'Acme <a@example.com>', to: ['victim@example.com'], subject: 'secret subject', tags: { k: 'v' } },
  ...over,
});

describe('resendEvent()', () => {
  it('reads id (header), type, email id and created_at; nothing about recipients, subject or tags', () => {
    const m = resendEvent('msg_2Lf9aBcDeF', payload());
    expect(m).toEqual({ event_id: 'msg_2Lf9aBcDeF', event_type: 'email.delivered', object_type: 'email', object_id: '56761188-7520-42d8-8898-ff6fc54ce618', provider_created: 1_771_803_672 });
    expect(JSON.stringify(m)).not.toMatch(/victim|secret subject|Acme/);
  });
  it('every documented email type passes through; livemode is never set (Resend has no such field)', () => {
    for (const type of ['email.sent', 'email.delivered', 'email.delivery_delayed', 'email.bounced', 'email.complained', 'email.failed', 'email.received']) {
      const m = resendEvent('msg_1', payload({ type }));
      expect(m?.event_type).toBe(type);
      expect(m).not.toHaveProperty('livemode');
    }
  });
  it('missing, odd or hostile values are dropped, never thrown', () => {
    expect(resendEvent(null, payload())).not.toHaveProperty('event_id');
    expect(resendEvent(undefined, payload())).not.toHaveProperty('event_id');
    expect(resendEvent('bad id with spaces\r\n', payload())).not.toHaveProperty('event_id');
    expect(resendEvent('x'.repeat(101), payload())).not.toHaveProperty('event_id');
    expect(resendEvent('msg_1', payload({ type: 'Email Delivered!' }))).not.toHaveProperty('event_type');
    expect(resendEvent('msg_1', payload({ created_at: 'not a date' }))).not.toHaveProperty('provider_created');
    expect(resendEvent('msg_1', payload({ created_at: '9999-01-01T00:00:00Z' }))).not.toHaveProperty('provider_created');
    expect(resendEvent('msg_1', payload({ data: null }))).not.toHaveProperty('object_id');
    expect(resendEvent('msg_1', payload({ data: { email_id: { evil: 1 } } }))).not.toHaveProperty('object_id');
    for (const v of [null, undefined, 'text', 42, [], true]) expect(() => resendEvent('msg_1', v)).not.toThrow();
    expect(resendEvent('msg_1', null)).toBeUndefined();
  });
});

describe('with ctx.verify', () => {
  let stub: Stub;
  beforeAll(async () => {
    stub = await startStub();
  });
  afterAll(async () => {
    await stub.close();
  });

  it('a verified Resend delivery arrives with the svix id as event id; the step name travels; the verifier result is returned untouched', async () => {
    const m = monitorFor(stub);
    const verified = payload();
    const handler = m.webhook({ provider: 'resend' }, async (ctx, svixId: string) => {
      const out = ctx.verify(() => verified, { event: (e) => resendEvent(svixId, e) });
      await ctx.step('email_status_update', () => 1);
      return out;
    });
    expect(await handler('msg_abc123')).toBe(verified);
    await m.flush();
    const v = ofKind(stub.records, 'verified');
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ provider: 'resend', event_id: 'msg_abc123', event_type: 'email.delivered', object_type: 'email', provider_created: 1_771_803_672 });
    expect(v[0]?.livemode ?? null).toBeNull();
    expect(JSON.stringify(stub.records)).not.toMatch(/victim|secret subject/);
    expect(ofKind(stub.records, 'finish')[0]?.steps?.map((s) => s.name)).toEqual(['email_status_update']);
  });

  it('a forged header with a failing verifier carries no identity (reject record only)', async () => {
    stub.records.length = 0;
    const m = monitorFor(stub);
    const handler = m.webhook({ provider: 'resend' }, (ctx, svixId: string) => {
      ctx.verify(() => {
        throw new Error('No matching signature found');
      }, { event: (e) => resendEvent(svixId, e) });
    });
    await expect(handler('msg_forged')).rejects.toThrow('No matching signature found');
    await m.flush();
    expect(ofKind(stub.records, 'verified')).toEqual([]);
    expect(ofKind(stub.records, 'reject')).toHaveLength(1);
  });

  it('the optional outbound label `resend.send` travels with host only (no path, query or key)', async () => {
    stub.records.length = 0;
    const m = monitorFor(stub);
    await m.webhook({ provider: 'stripe' }, async (ctx) => {
      ctx.verify(() => ({ id: 'evt_1', type: 'checkout.session.completed' }));
      await ctx.fetch('resend.send', `${stub.url}/emails?key=re_secret_123`, { method: 'POST', headers: { authorization: 'Bearer re_secret_123' }, body: '{}' }, { timeoutMs: 5000 });
    })();
    await m.flush();
    const [call] = ofKind(stub.records, 'call');
    expect(call).toMatchObject({ label: 'resend.send', host: '127.0.0.1', method: 'POST', timeout_set: true });
    expect(JSON.stringify(stub.records)).not.toMatch(/re_secret_123|\/emails/);
  });
});
