import { describe, expect, it } from 'vitest';
import { ALERT_DEFAULT_LIVE_KINDS, configRecord, fixGuide, looksPublicSecret, urlSuspicion, type DeployEnv } from '../src';

// P3.4: which reported addresses and names look wrong, and what the report may carry.
const url = (host: string, deployEnv: DeployEnv = 'production', scheme: 'http' | 'https' | 'other' = 'https', env: 'test' | 'live' = 'live') =>
  urlSuspicion({ host, scheme, deployEnv, env });

describe('urlSuspicion', () => {
  it.each([
    ['localhost', 'local_host'], ['127.0.0.1', 'local_host'], ['0.0.0.0', 'local_host'], ['::1', 'local_host'], ['db.local', 'local_host'],
    ['abc.ngrok-free.app', 'tunnel_host'], ['abc.ngrok-free.dev', 'tunnel_host'], ['x-y.trycloudflare.com', 'tunnel_host'],
    ['uuid-00.picard.replit.dev', 'preview_host'], ['shop-git-fix-login-acme.vercel.app', 'preview_host'],
  ])('production flags %s as %s', (host, reason) => {
    expect(url(host)).toBe(reason);
  });
  it.each(['shop.vercel.app', 'shop-acme.vercel.app', 'app.example.com', 'shop.replit.app', 'localhost.example.com', 'ngrok.io.example.com'])('production accepts %s', (host) => {
    expect(url(host)).toBeNull();
  });
  it('plain http is wrong in production only', () => {
    expect(url('app.example.com', 'production', 'http')).toBe('plain_http');
    expect(url('app.example.com', 'preview', 'http')).toBeNull();
    expect(url('app.example.com', 'production', 'other')).toBeNull();
  });
  it('preview deployments may point at preview hosts but not at this machine or a tunnel', () => {
    expect(url('shop-git-x-acme.vercel.app', 'preview')).toBeNull();
    expect(url('localhost', 'preview')).toBe('local_host');
    expect(url('a.ngrok.app', 'preview')).toBe('tunnel_host');
  });
  it('a development run is never judged; with no deployment kind the key decides', () => {
    expect(url('localhost', 'development')).toBeNull();
    expect(url('localhost', 'unknown', 'http', 'test')).toBeNull();
    expect(url('localhost', 'unknown', 'http', 'live')).toBe('local_host');
  });
});

describe('looksPublicSecret', () => {
  it.each(['NEXT_PUBLIC_STRIPE_SECRET_KEY', 'VITE_SUPABASE_SERVICE_ROLE_KEY', 'REACT_APP_PRIVATE_KEY', 'PUBLIC_DB_PASSWORD', 'NEXT_PUBLIC_database_url'])('flags %s', (n) => {
    expect(looksPublicSecret(n)).toBe(true);
  });
  it.each(['NEXT_PUBLIC_SUPABASE_ANON_KEY', 'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', 'VITE_MAPBOX_TOKEN', 'STRIPE_SECRET_KEY', 'MY_NEXT_PUBLIC_SECRET'])('leaves %s', (n) => {
    expect(looksPublicSecret(n)).toBe(false);
  });
});

describe('config record with addresses', () => {
  const base = { kind: 'config', sdk_instance: '11111111-1111-4111-8111-111111111111', checked: [], missing: [] };
  const u = { label: 'APP_URL', host: 'app.example.com', scheme: 'https' };
  it('accepts addresses without names, with or without a deployment kind', () => {
    expect(configRecord.safeParse({ ...base, urls: [u] }).success).toBe(true);
    expect(configRecord.safeParse({ ...base, urls: [u], deploy_env: 'preview' }).success).toBe(true);
  });
  it('drops anything but label, host and scheme (I3)', () => {
    const parsed = configRecord.parse({ ...base, urls: [{ ...u, path: '/canary', value: 'https://user:canary@app.example.com' }] });
    expect(JSON.stringify(parsed)).not.toContain('canary');
  });
  it.each([
    ['empty report', {}], ['a path in the host', { urls: [{ ...u, host: 'a.com/x' }] }], ['credentials in the host', { urls: [{ ...u, host: 'user@a.com' }] }],
    ['upper case host', { urls: [{ ...u, host: 'A.com' }] }], ['bad label', { urls: [{ ...u, label: 'A B' }] }], ['bad scheme', { urls: [{ ...u, scheme: 'ftp' }] }],
    ['over 20 addresses', { urls: Array.from({ length: 21 }, (_v, i) => ({ ...u, label: `L${i}` })) }], ['unknown deployment', { urls: [u], deploy_env: 'staging' }],
  ])('refuses %s', (_n, extra) => {
    expect(configRecord.safeParse({ ...base, ...extra }).success).toBe(false);
  });
});

describe('guidance', () => {
  it('both new kinds have their own guidance and alert when live', () => {
    expect(fixGuide({ kind: 'env_public_secret', evidence: { name: 'NEXT_PUBLIC_A_SECRET' } })).toMatchObject({ code: 'ENV_PUBLIC_PREFIX_SECRET', generic: false });
    expect(fixGuide({ kind: 'config_url_suspect', evidence: { label: 'APP_URL', host: 'localhost' } })).toMatchObject({ code: 'ENV_URL_SUSPECT', generic: false });
    expect(ALERT_DEFAULT_LIVE_KINDS).toEqual(expect.arrayContaining(['config_url_suspect', 'env_public_secret']));
  });
});
