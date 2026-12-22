import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('dashboard hosting headers', () => {
  const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const headers = Object.fromEntries(config.headers.find(rule => rule.source === '/(.*)').headers.map(item => [item.key, item.value]));

  it('every page: no framing, HTTPS only, no sniffing, no referrer', () => {
    expect(headers['Content-Security-Policy']).toBe("frame-ancestors 'none'; script-src 'self'; object-src 'none'; base-uri 'self'");
    expect(headers['Strict-Transport-Security']).toMatch(/max-age=\d{7,}/);
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
  });

  it('app routes load the page; the SDK file and assets are served as files', () => {
    const match = new RegExp(`^${config.rewrites[0].source}$`);
    expect(match.test('/app/events')).toBe(true);
    expect(match.test('/signal-sdk.mjs')).toBe(false);
    expect(match.test('/assets/index.js')).toBe(false);
  });
});
