import { readFileSync } from 'node:fs';
import { INGEST_LIMITS, PROVIDER_RE, generateApiKey, parseApiKey } from '@signal/shared';
import { describe, expect, it } from 'vitest';
import { VERSION } from '../src';
import { KEY_RE, LIMITS, PROVIDER_RE as PROVIDER_RE_SDK } from '../src/util';

describe('SDK ↔ server contract constants', () => {
  it('limits match the server allowlist limits', () => {
    expect(LIMITS.maxSteps).toBe(INGEST_LIMITS.maxSteps);
    expect(LIMITS.maxCalls).toBe(INGEST_LIMITS.maxCalls);
    expect(LIMITS.maxErrorMessage).toBe(INGEST_LIMITS.maxErrorMessage);
    expect(LIMITS.maxMs).toBe(INGEST_LIMITS.maxMs);
    expect(LIMITS.maxBatch).toBe(INGEST_LIMITS.maxBatch);
  });

  it('provider + key patterns accept/reject exactly like the server', () => {
    const providers = ['stripe', 'resend', 'github', 'custom:x', 'custom:my-app_1', 'custom:', 'custom:UPPER', 'custom:' + 'a'.repeat(40), 'custom:' + 'a'.repeat(41), 'paypal', 'Stripe', ' stripe', 'stripe\n'];
    for (const p of providers) expect(PROVIDER_RE_SDK.test(p), p).toBe(PROVIDER_RE.test(p));
    const live = generateApiKey('live').raw;
    const test = generateApiKey('test').raw;
    const keys = [live, test, `${live}x`, live.slice(0, -1), 'sig_dev_' + 'A'.repeat(43), 'sk_live_' + 'A'.repeat(43), ` ${live}`, `${live}\n`];
    for (const k of keys) expect(KEY_RE.test(k), k).toBe(parseApiKey(k) !== null);
  });

  it('the npm proof function imports this version: the edge tests serve only the one built here', () => {
    const source = readFileSync(new URL('../../../examples/supabase-stripe/supabase/functions/proof-npm/index.ts', import.meta.url), 'utf8');
    expect(source).toContain(`'npm:@signal-sdk/monitor@${VERSION}'`);
  });
  it('VERSION equals package.json version', () => {
    expect(VERSION).toBe((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version);
  });
});
