import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FAST, monitorFor, ofKind, startStub, type Stub } from './helpers';

// P3.4: what checkConfig() sends. Names, labels, host names, schemes: nothing else of any value.
let stub: Stub;
beforeEach(async () => { stub = await startStub(); });
afterEach(async () => { await stub.close(); });

const values: Record<string, string> = { STRIPE_SECRET_KEY: 'canary-value', VERCEL_ENV: 'preview' };

describe('checkConfig', () => {
  it('sends host names and schemes, never paths, queries, credentials or values', async () => {
    const monitor = monitorFor(stub, { internals: FAST, getEnv: (n) => values[n] });
    const missing = await monitor.checkConfig({
      env: ['STRIPE_SECRET_KEY', 'ABSENT'],
      urls: {
        APP_URL: 'https://user:canary-pw@App.Example.com:8443/canary-path?t=canary-q', LOCAL: 'http://localhost:3000', SIX: 'http://[::1]:5432/x',
        BARE: 'my-app.vercel.app', DB: 'postgres://u:canary-db@db.example.com:5432/canary', EMPTY: '', UNSET: undefined,
      },
    });
    await monitor.flush();
    expect(missing).toEqual(['ABSENT']);
    const [record] = ofKind(stub.records, 'config');
    expect(record?.deploy_env).toBe('preview');
    expect(record?.urls).toEqual([
      { label: 'APP_URL', host: 'app.example.com', scheme: 'https' }, { label: 'LOCAL', host: 'localhost', scheme: 'http' },
      { label: 'SIX', host: '::1', scheme: 'http' }, { label: 'BARE', host: 'my-app.vercel.app', scheme: 'other' },
      { label: 'DB', host: 'db.example.com', scheme: 'other' },
    ]);
    expect(JSON.stringify(stub.records)).not.toContain('canary');
  });
  it('a secret passed by mistake is not sent as a host name, and never throws', async () => {
    const monitor = monitorFor(stub, { internals: FAST, getEnv: (n) => values[n] });
    const jwt = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.${'a1'.repeat(20)}`;
    await expect(monitor.checkConfig({ urls: { A: ['sk_test', 'canarycanary'].join('_'), B: jwt, C: 'canarytoken', 'bad label': 'https://a.com', D: 'https://' } })).resolves.toEqual([]);
    await monitor.flush();
    expect(ofKind(stub.records, 'config')).toEqual([]);
  });
});
