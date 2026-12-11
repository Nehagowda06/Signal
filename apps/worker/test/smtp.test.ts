import { afterEach, describe, expect, it } from 'vitest';
import { EmailSendError } from '@signal/shared';
import { classifySmtpError, createSmtpSender, smtpTransportOptions, type SmtpTransport } from '../src/alerts/smtp';
import { header, startFakeSmtp, type FakeSmtp } from './fake-smtp';

const PASS = ['app', 'CANARYPASS1234'].join('-');
const USER = 'sender.canary@example.test';
const ADDR = 'canary.person@example.com';
const FROM = 'Signal Alerts <alerts@example.test>';
const OUTBOX = '0b6f4c1e-6c6e-4c47-9b49-2f5a7c0d9e11';
const msg = { to: ADDR, subject: 'Hello subject', text: 'plain body', html: '<p>html body</p>', headers: { 'List-Unsubscribe': '<https://x.test/u>' }, idempotencyKey: OUTBOX };

let fake: FakeSmtp | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

async function live(replies = {}, over: { tls?: 'none' | 'starttls'; timeoutMs?: number; port?: number } = {}) {
  fake = await startFakeSmtp(replies);
  return createSmtpSender({ host: '127.0.0.1', port: over.port ?? fake.port, user: USER, pass: PASS, tls: over.tls ?? 'none', from: FROM, timeoutMs: over.timeoutMs ?? 3000 });
}
const fail = async (p: Promise<unknown>): Promise<EmailSendError> => {
  const e: unknown = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(EmailSendError);
  return e as EmailSendError;
};

describe('smtp sender: delivery (real Nodemailer ↔ local fake SMTP server)', () => {
  it('delivers: authenticates, correct envelope + headers + body, deterministic Message-ID, returns no provider id', async () => {
    const s = await live();
    const r = await s.send(msg);
    const got = fake?.got;
    expect(got?.auth).toEqual([{ user: USER, pass: PASS }]);
    expect(got?.mailFrom).toEqual(['<alerts@example.test>']);
    expect(got?.rcpt).toEqual([`<${ADDR}>`]);
    const data = got?.data[0] ?? '';
    expect(header(data, 'From')).toBe(FROM);
    expect(header(data, 'To')).toBe(ADDR);
    expect(header(data, 'Subject')).toBe('Hello subject');
    expect(header(data, 'Message-ID')).toBe(`<${OUTBOX}@example.test>`);
    expect(header(data, 'List-Unsubscribe')).toBe('<https://x.test/u>');
    expect(data).toContain('plain body');
    expect(data).toContain('<p>html body</p>');
    expect(r.providerId).toBeNull();
  });

  it('a non-UUID idempotency key never reaches a header (library generates its own Message-ID)', async () => {
    const s = await live();
    await s.send({ ...msg, idempotencyKey: 'x>\r\nBcc: spy@evil.test' });
    const data = fake?.got.data[0] ?? '';
    expect(header(data, 'Bcc')).toBeUndefined();
    expect(header(data, 'Message-ID')).not.toContain(OUTBOX);
  });

  it('retry of the same outbox row sends the same Message-ID (duplicate = same message)', async () => {
    const s = await live();
    await s.send(msg);
    await s.send(msg);
    expect(fake?.got.data.map((d) => header(d, 'Message-ID'))).toEqual([`<${OUTBOX}@example.test>`, `<${OUTBOX}@example.test>`]);
  });

  it('STARTTLS is REQUIRED: a server that does not offer it → failure, nothing sent, password never transmitted', async () => {
    const s = await live({}, { tls: 'starttls' });
    const e = await fail(s.send(msg));
    expect(e.failure).toBe('transient');
    expect(fake?.got.auth).toEqual([]);
    expect(fake?.got.data).toEqual([]);
    expect(e.message).not.toMatch(/canary/i);
  });
});

describe('smtp sender: failures are classified, fixed text only', () => {
  const cases: { name: string; replies: Record<string, string>; failure: EmailSendError['failure']; text: RegExp }[] = [
    { name: 'bad credentials (535) = OUR config → transient (queue until fixed)', replies: { auth: '535 5.7.8 Username and Password not accepted' }, failure: 'transient', text: /authentication failed/ },
    { name: 'mailbox rejected (550) → permanent', replies: { rcpt: '550 5.1.1 no such user canary.person@example.com' }, failure: 'permanent', text: /rejected/ },
    { name: 'temporary 421 → transient', replies: { data: '421 4.7.0 try again later' }, failure: 'transient', text: /temporary/ },
    { name: 'temporary 452 → transient', replies: { rcpt: '452 4.2.2 mailbox full' }, failure: 'transient', text: /temporary/ },
    { name: 'Gmail daily quota (550 5.4.5) → rate_limited with a long defer', replies: { data: '550 5.4.5 Daily user sending quota exceeded' }, failure: 'rate_limited', text: /quota/ },
  ];
  for (const c of cases) {
    it(c.name, async () => {
      const s = await live(c.replies);
      const e = await fail(s.send(msg));
      expect(e.failure).toBe(c.failure);
      expect(e.message).toMatch(c.text);
      for (const canary of [PASS, USER, ADDR]) expect(e.message).not.toContain(canary);
      if (c.failure === 'rate_limited') expect(e.retryAfterMs).toBeGreaterThanOrEqual(600_000);
    });
  }

  it('connection refused → transient, fixed text', async () => {
    const s = await live({}, { port: 1 });
    const e = await fail(s.send(msg));
    expect(e.failure).toBe('transient');
    expect(e.message).toBe('smtp connection failed');
  });

  it('server that never greets → bounded by the timeout, transient', async () => {
    const s = await live({ silent: true }, { timeoutMs: 300 });
    const t0 = Date.now();
    const e = await fail(s.send(msg));
    expect(e.failure).toBe('transient');
    expect(e.message).toMatch(/timeout/);
    expect(Date.now() - t0).toBeLessThan(2500);
  });

  it('unknown library error → transient with fixed text (never the library message)', async () => {
    const transport: SmtpTransport = { sendMail: () => Promise.reject(new Error(`boom ${ADDR} ${PASS}`)) };
    const s = createSmtpSender({ host: 'h', port: 587, user: USER, pass: PASS, tls: 'starttls', from: FROM, timeoutMs: 500, transport });
    const e = await fail(s.send(msg));
    expect(e).toMatchObject({ failure: 'transient', message: 'smtp send failed' });
  });

  it('a send that fails AFTER the timeout fired does not become an unhandled rejection', async () => {
    let reject: (e: Error) => void = () => undefined;
    const transport: SmtpTransport = { sendMail: () => new Promise((_, rej) => { reject = rej; }) };
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown): void => { unhandled.push(e); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const s = createSmtpSender({ host: 'h', port: 587, user: USER, pass: PASS, tls: 'starttls', from: FROM, timeoutMs: 50, transport });
      const e = await fail(s.send(msg));
      expect(e.message).toMatch(/timeout/);
      reject(new Error('late'));
      await new Promise((x) => setTimeout(x, 50));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });
});

describe('smtp transport options', () => {
  const base = { host: 'smtp.gmail.com', port: 587, user: USER, pass: PASS, timeoutMs: 10_000 };

  it('gmail STARTTLS: secure=false + requireTLS (no plaintext fallback), bounded timeouts, logging/debug OFF, no file/url access', () => {
    const o = smtpTransportOptions({ ...base, tls: 'starttls' });
    expect(o).toMatchObject({
      host: 'smtp.gmail.com', port: 587, secure: false, requireTLS: true, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000,
      logger: false, debug: false, disableFileAccess: true, disableUrlAccess: true, auth: { user: USER, pass: PASS },
    });
    expect(o).not.toHaveProperty('ignoreTLS');
    expect(o).not.toHaveProperty('tls'); // certificate validation stays at the library default (on)
  });

  it('implicit TLS (465) and none (tests only)', () => {
    expect(smtpTransportOptions({ ...base, port: 465, tls: 'implicit' })).toMatchObject({ secure: true });
    expect(smtpTransportOptions({ ...base, tls: 'none' })).toMatchObject({ secure: false, ignoreTLS: true });
  });
});

describe('classifySmtpError', () => {
  it.each([
    [{ code: 'EAUTH', responseCode: 535 }, 'transient'],
    [{ code: 'ETIMEDOUT' }, 'transient'],
    [{ code: 'ESOCKET' }, 'transient'],
    [{ code: 'EENVELOPE' }, 'permanent'],
    [{ responseCode: 554 }, 'permanent'],
    [{ responseCode: 451 }, 'transient'],
    [{ response: '550 5.4.5 quota', responseCode: 550 }, 'rate_limited'],
    [new Error('plain'), 'transient'],
    ['not an error', 'transient'],
    [null, 'transient'],
  ])('%j → %s', (err, failure) => {
    expect(classifySmtpError(err).failure).toBe(failure);
  });
});
