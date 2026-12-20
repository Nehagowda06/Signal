import { describe, expect, it } from 'vitest';
import { evaluateOauth, oauthReason, oauthSpecSchema, type OauthSpec } from '../src';

const spec = (over: Partial<OauthSpec> = {}): OauthSpec => ({ appOrigin: 'https://app.example.com', redirectUris: ['https://app.example.com/auth/callback'], callbackPath: '/auth/callback', ...over });

describe('evaluateOauth', () => {
  it('a matching address is consistent, and a local one beside it is listed without failing the check', () => {
    expect(evaluateOauth(spec(), 'live').consistent).toBe(true);
    const r = evaluateOauth(spec({ redirectUris: ['https://app.example.com/auth/callback', 'http://localhost:3000/auth/callback'] }), 'live');
    expect(r.consistent).toBe(true);
    expect(r.uris[1]?.issues).toEqual(expect.arrayContaining(['local_host', 'other_host']));
  });
  it.each([
    ['https://app.example.com/auth/callback/', 'trailing_slash'],
    ['https://app.example.com/login', 'other_path'],
    ['http://app.example.com/auth/callback', 'plain_http'],
    ['https://www.app.example.com/auth/callback', 'other_host'],
    ['http://localhost:3000/auth/callback', 'local_host'],
    ['https://abc.ngrok-free.app/auth/callback', 'tunnel_host'],
    ['https://shop-git-main-me.vercel.app/auth/callback', 'preview_host'],
  ])('%s → %s', (uri, issue) => {
    const r = evaluateOauth(spec({ redirectUris: [uri] }), 'live');
    expect(r.consistent).toBe(false);
    expect(r.uris[0]?.issues).toContain(issue);
  });
  it('a local app is fine with test keys and wrong with live keys', () => {
    const local = spec({ appOrigin: 'http://localhost:3000', redirectUris: ['http://localhost:3000/auth/callback'] });
    expect(evaluateOauth(local, 'test').consistent).toBe(true);
    const live = evaluateOauth(local, 'live');
    expect(live).toMatchObject({ consistent: false, originIssue: 'local_host' });
    expect(oauthReason(live)).toMatch(/your app address points at the machine itself/);
  });
  it('without a callback path any path on the app host fits', () => {
    expect(evaluateOauth({ appOrigin: 'https://app.example.com', redirectUris: ['https://app.example.com/x'] }, 'live').consistent).toBe(true);
  });
  it('rejects what must never be stored: credentials, query, fragment, other schemes, extra fields', () => {
    expect(oauthSpecSchema.safeParse(spec()).success).toBe(true);
    for (const uri of ['https://u:p@app.example.com/cb', 'https://app.example.com/cb?code=abc', 'https://app.example.com/cb#t', 'javascript:alert(1)', 'myapp://cb', 'https://app.example.com/a b']) {
      expect(oauthSpecSchema.safeParse(spec({ redirectUris: [uri] })).success).toBe(false);
    }
    expect(oauthSpecSchema.safeParse(spec({ appOrigin: 'https://app.example.com/path' })).success).toBe(false);
    expect(oauthSpecSchema.safeParse(spec({ redirectUris: [] })).success).toBe(false);
    expect(oauthSpecSchema.safeParse({ ...spec(), clientSecret: 'x' }).success).toBe(false);
  });
});
