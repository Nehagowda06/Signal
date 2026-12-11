import { describe, expect, it } from 'vitest';
import { PermanentError, createLogger } from '../src';
import { FakeClock, FakeEmailSender } from '../src/testing';

function capture(): { lines: string[]; dest: { write(s: string): void } } {
  const lines: string[] = [];
  return { lines, dest: { write: (s: string) => void lines.push(s) } };
}

describe('logger redaction (canary)', () => {
  it('redacts secrets at top level, nested, headers; strips query from req', () => {
    const { lines, dest } = capture();
    const log = createLogger({ level: 'info', name: 't', destination: dest });
    log.info({ password: 'CANARY1', token: 'CANARY2', body: 'CANARY3', ctx: { secret: 'CANARY4', authorization: 'CANARY5' } }, 'x');
    log.info({ req: { method: 'GET', url: '/p?api_key=CANARY6', headers: { authorization: 'CANARY7', 'x-api-key': 'CANARY8' } } }, 'y');
    const out = lines.join('');
    for (let i = 1; i <= 8; i++) expect(out).not.toContain(`CANARY${i}`);
    expect(out).toContain('"path":"/p"');
  });

  it('truncates error message, keeps code', () => {
    const { lines, dest } = capture();
    const log = createLogger({ level: 'info', name: 't', destination: dest });
    log.error({ err: new PermanentError('internal_error', { message: 'a'.repeat(1000) }) }, 'z');
    const rec = JSON.parse(lines.join('')) as { err: { message: string; type: string } };
    expect(rec.err.message).toHaveLength(300);
    expect(rec.err.type).toBe('PermanentError');
  });
});

describe('test fakes', () => {
  it('FakeClock advances only on demand', () => {
    const c = new FakeClock('2026-01-01T00:00:00Z');
    c.advance(1500);
    expect(c.now().toISOString()).toBe('2026-01-01T00:00:01.500Z');
  });

  it('FakeEmailSender records', async () => {
    const s = new FakeEmailSender();
    await s.send({ to: 'a@b.c', subject: 's', text: 't' });
    expect(s.sent).toHaveLength(1);
  });
});
