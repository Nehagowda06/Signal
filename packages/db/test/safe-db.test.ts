import { describe, expect, it } from 'vitest';
import { assertSafeDb } from '../src';

const allowedHosts = ['localhost', '127.0.0.1', '::1'];

describe('assertSafeDb', () => {
  it.each(['postgres://u:p@localhost/db', 'postgres://u:p@127.0.0.1:5432/db', 'postgres://u:p@[::1]:5432/db'])('allows %s', (url) => {
    expect(() => { assertSafeDb(url, { appEnv: 'test', allowedHosts }); }).not.toThrow();
  });

  it.each(['postgres://u:p@db.supabase.co/db', 'postgres://u:p@localhost.evil.com/db', 'postgres:///db?host=/tmp', 'not a url'])(
    'refuses %s',
    (url) => {
      expect(() => { assertSafeDb(url, { appEnv: 'development', allowedHosts }); }).toThrow(/Refusing/);
    },
  );

  it('refuses production even for localhost', () => {
    expect(() => { assertSafeDb('postgres://u:p@localhost/db', { appEnv: 'production', allowedHosts }); }).toThrow(/production/);
  });

  it('never prints password', () => {
    try {
      assertSafeDb('postgres://u:CANARYPW@evil.example/db', { appEnv: 'test', allowedHosts });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain('CANARYPW');
    }
  });
});
