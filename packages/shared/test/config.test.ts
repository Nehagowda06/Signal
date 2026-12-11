import { describe, expect, it } from 'vitest';
import { AppError, parseConfig, parseMigratorConfig, parseMonitorWorkerConfig, parseWorkerConfig } from '../src';

const valid = { APP_ENV: 'test', DATABASE_URL: 'postgres://u:CANARYPW@localhost:5432/db', SUPABASE_URL: 'https://abc.supabase.co/' };

describe('parseConfig', () => {
  it('applies defaults', () => {
    const c = parseConfig(valid);
    expect(c).toMatchObject({ appEnv: 'test', port: 3001, bodyLimitBytes: 65_536, allowPrivateTargets: false });
    expect(c.dbAllowedHosts).toEqual(['localhost', '127.0.0.1', '::1']);
  });

  it('derives issuer + JWKS url, requires https outside dev/test', () => {
    const c = parseConfig(valid);
    expect([c.authIssuer, c.authJwksUrl, c.authAudience]).toEqual([
      'https://abc.supabase.co/auth/v1', 'https://abc.supabase.co/auth/v1/.well-known/jwks.json', 'authenticated',
    ]);
    expect(() => parseConfig({ ...valid, APP_ENV: 'staging', SUPABASE_URL: 'http://abc.supabase.co' })).toThrow(/SUPABASE_URL/);
    expect(parseConfig({ ...valid, SUPABASE_URL: 'http://localhost:54321' }).authIssuer).toBe('http://localhost:54321/auth/v1');
  });

  it('fails fast on missing required', () => {
    expect(() => parseConfig({})).toThrow(/APP_ENV.*DATABASE_URL|DATABASE_URL.*APP_ENV/);
  });

  it('rejects bad values and boundary ints', () => {
    expect(() => parseConfig({ ...valid, PORT: '0' })).toThrow(/PORT/);
    expect(() => parseConfig({ ...valid, PORT: '65536' })).toThrow(/PORT/);
    expect(() => parseConfig({ ...valid, APP_ENV: 'prod' })).toThrow(/APP_ENV/);
    expect(parseConfig({ ...valid, PORT: '65535' }).port).toBe(65_535);
  });

  it('refuses test-only flag in production', () => {
    expect(() => parseConfig({ ...valid, APP_ENV: 'production', ALLOW_PRIVATE_TARGETS: 'true' })).toThrow(/ALLOW_PRIVATE_TARGETS/);
    expect(parseConfig({ ...valid, APP_ENV: 'test', ALLOW_PRIVATE_TARGETS: 'true' }).allowPrivateTargets).toBe(true);
  });

  it('never leaks values in error', () => {
    try {
      parseConfig({ APP_ENV: 'test', DATABASE_URL: 'mysql://u:CANARYPW@h/db' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as Error).message).not.toContain('CANARYPW');
    }
  });
});

describe('parseMigratorConfig', () => {
  it('requires MIGRATOR_DATABASE_URL, ignores DATABASE_URL', () => {
    expect(() => parseMigratorConfig({ APP_ENV: 'test', DATABASE_URL: valid.DATABASE_URL })).toThrow(/MIGRATOR_DATABASE_URL/);
    expect(parseMigratorConfig({ APP_ENV: 'test', MIGRATOR_DATABASE_URL: valid.DATABASE_URL }).appEnv).toBe('test');
  });
});

describe('parseWorkerConfig', () => {
  const ok = { APP_ENV: 'test', WORKER_DATABASE_URL: 'postgres://u:p@localhost:5432/db' };

  it('defaults are sane and bounded', () => {
    const c = parseWorkerConfig(ok);
    expect(c).toMatchObject({ pollIntervalMs: 1000, leaseMs: 60_000, detectConcurrency: 4, sweepBatch: 200, sweepMaxBatches: 10 });
    expect(c.detect).toEqual({ slowRatio: 0.8, outboundSlowMs: 5000, incompleteDefaultDeadlineMs: 300_000, incompleteTimeoutMultiplier: 3, incompleteGraceMs: 60_000 });
  });

  it('fails fast listing keys + codes only (never values)', () => {
    expect(() => parseWorkerConfig({ APP_ENV: 'test', WORKER_DATABASE_URL: 'nope-SECRETVALUE', SLOW_RATIO: '7' })).toThrow(/WORKER_DATABASE_URL.*SLOW_RATIO|SLOW_RATIO.*WORKER_DATABASE_URL/);
    try {
      parseWorkerConfig({ APP_ENV: 'test', WORKER_DATABASE_URL: 'nope-SECRETVALUE' });
    } catch (e) {
      expect((e as Error).message).not.toContain('SECRETVALUE');
    }
  });

  it.each([['SLOW_RATIO', '0'], ['SLOW_RATIO', '1.5'], ['WORKER_LEASE_MS', '10'], ['WORKER_DETECT_CONCURRENCY', '0'], ['SWEEP_BATCH', '100000'], ['INCOMPLETE_TIMEOUT_MULTIPLIER', '0']])('rejects %s=%s', (k, v) => {
    expect(() => parseWorkerConfig({ ...ok, [k]: v })).toThrow(/invalid|Invalid/i);
  });

  it('refuses test-only flags in production', () => {
    expect(() => parseWorkerConfig({ ...ok, APP_ENV: 'production', ALLOW_PRIVATE_TARGETS: 'true' })).toThrow(/ALLOW_PRIVATE_TARGETS/);
  });
});

describe('alert config (P1.6)', () => {
  const w = { APP_ENV: 'test', WORKER_DATABASE_URL: 'postgres://u:p@localhost/db' };
  const PASS = ['app', 'CANARYPASS12345'].join('-');
  const common = {
    ALERT_TOKEN_SECRET: 's'.repeat(32), EMAIL_FROM: 'Alerts@Example.com', PUBLIC_API_URL: 'http://localhost:3001/', DASHBOARD_URL: 'http://localhost:5173',
  };
  const smtp = { ...common, SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '587', SMTP_USER: 'me@gmail.com', SMTP_PASS: PASS };
  const resend = { ...common, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: ['re', 'CANARYKEY123456'].join('_') };
  const prod = { PUBLIC_API_URL: 'https://api.example.com', DASHBOARD_URL: 'https://app.example.com' };

  it('worker: no mail settings → planning only (mail null)', () => {
    const none = parseWorkerConfig(w);
    expect(none.mail).toBeNull();
    expect(none.alerts).toMatchObject({ cooldownMs: 3_600_000, projectDailyCap: 50, globalDailyCap: 100, breakerFailures: 5 });
  });

  it('worker: SMTP is the default provider; STARTTLS default; address normalized, urls trimmed', () => {
    const full = parseWorkerConfig({ ...w, ...smtp });
    expect(full.mail).toMatchObject({
      provider: { kind: 'smtp', host: 'smtp.gmail.com', port: 587, user: 'me@gmail.com', pass: PASS, tls: 'starttls' },
      fromAddress: 'alerts@example.com', publicApiUrl: 'http://localhost:3001', dashboardUrl: 'http://localhost:5173',
    });
  });

  it('worker: EMAIL_PROVIDER=resend still selectable (modular provider)', () => {
    const full = parseWorkerConfig({ ...w, ...resend });
    expect(full.mail?.provider).toMatchObject({ kind: 'resend', apiUrl: 'https://api.resend.com' });
  });

  it('worker: a PARTIAL mail config is an error naming the missing keys (never values)', () => {
    expect(() => parseWorkerConfig({ ...w, SMTP_PASS: PASS })).toThrow(/SMTP_HOST.*SMTP_USER|SMTP_USER.*SMTP_HOST/);
    expect(() => parseWorkerConfig({ ...w, ...smtp, SMTP_USER: undefined })).toThrow(/SMTP_USER/);
    expect(() => parseWorkerConfig({ ...w, RESEND_API_KEY: ['re', 'CANARYKEY123456'].join('_') })).toThrow(/SMTP_HOST/); // forgot EMAIL_PROVIDER=resend
    for (const bad of [{ SMTP_PASS: PASS }, { ...smtp, SMTP_PORT: '99999' }]) {
      try {
        parseWorkerConfig({ ...w, ...bad });
        expect.unreachable();
      } catch (e) {
        expect((e as Error).message).not.toContain('CANARYPASS');
      }
    }
  });

  it('worker: production requires mail settings + https + TLS; bad from-address refused', () => {
    expect(() => parseWorkerConfig({ ...w, APP_ENV: 'production' })).toThrow(/SMTP_PASS/);
    expect(() => parseWorkerConfig({ ...w, ...smtp, APP_ENV: 'production' })).toThrow(/PUBLIC_API_URL/); // http not allowed
    const admin = { SUPABASE_URL: 'https://abc.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'x'.repeat(40) }; // account deletion (P1.10)
    expect(() => parseWorkerConfig({ ...w, ...smtp, ...prod, APP_ENV: 'production' })).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(parseWorkerConfig({ ...w, ...smtp, ...prod, ...admin, APP_ENV: 'production' }).mail).not.toBeNull();
    expect(() => parseWorkerConfig({ ...w, ...smtp, ...prod, APP_ENV: 'production', SMTP_TLS: 'none' })).toThrow(/SMTP_TLS/);
    expect(parseWorkerConfig({ ...w, ...smtp, SMTP_TLS: 'none' }).mail?.provider).toMatchObject({ tls: 'none' }); // test servers
    expect(parseWorkerConfig({ ...w, ...smtp, ...prod, ...admin, APP_ENV: 'production', SMTP_PORT: '465', SMTP_TLS: 'implicit' }).mail?.provider).toMatchObject({ tls: 'implicit', port: 465 });
    expect(() => parseWorkerConfig({ ...w, ...smtp, EMAIL_FROM: 'a@b.co\r\nBcc: x@y.zz' })).toThrow(/EMAIL_FROM/);
    expect(() => parseWorkerConfig({ ...w, ...smtp, ALERT_TOKEN_SECRET: 'short' })).toThrow(/ALERT_TOKEN_SECRET/);
    expect(() => parseWorkerConfig({ ...w, ...resend, APP_ENV: 'production' })).toThrow(/PUBLIC_API_URL/);
  });

  it('api: secrets optional outside production (alert links fail closed); production needs the token secret, webhook secret only for resend', () => {
    const base = { ...valid };
    expect(parseConfig(base)).toMatchObject({ alertTokenSecret: null, emailWebhookSecret: null, alertMaxRecipientsPerProject: 5, alertVerifyMaxPerDay: 3 });
    const prodBase = { ...base, APP_ENV: 'production', SUPABASE_URL: 'https://abc.supabase.co' };
    expect(() => parseConfig(prodBase)).toThrow(/ALERT_TOKEN_SECRET/);
    expect(parseConfig({ ...prodBase, ALERT_TOKEN_SECRET: 's'.repeat(32) }).alertTokenSecret).toBe('s'.repeat(32)); // smtp: no bounce feed
    expect(() => parseConfig({ ...prodBase, ALERT_TOKEN_SECRET: 's'.repeat(32), EMAIL_PROVIDER: 'resend' })).toThrow(/EMAIL_WEBHOOK_SECRET/);
    const ok = parseConfig({ ...prodBase, EMAIL_PROVIDER: 'resend', ALERT_TOKEN_SECRET: 's'.repeat(32), EMAIL_WEBHOOK_SECRET: ['whsec', 'dGVzdA=='].join('_') });
    expect(ok.emailWebhookSecret).not.toBeNull();
  });
});

describe('monitor config (P1.7)', () => {
  const mon = { APP_ENV: 'test', MONITOR_DATABASE_URL: 'postgres://u:CANARYPW@localhost:5432/db' };
  const prod = { APP_ENV: 'production', MONITOR_DATABASE_URL: 'postgres://u:CANARYPW@db.example.com:5432/db', DB_ALLOWED_HOSTS: 'db.example.com', MONITOR_ABUSE_URL: 'https://signal.example.com/abuse' };

  it('api defaults: quota, interval floor, timeouts, ports 80+443', () => {
    expect(parseConfig(valid)).toMatchObject({
      monitorsPerProject: 10, monitorMinIntervalS: 60, monitorDefaultTimeoutMs: 10_000, monitorMaxTimeoutMs: 30_000, monitorAllowedPorts: [80, 443], rateLimitMonitorPerMinute: 10,
    });
  });

  it.each([
    ['0', false], ['65536', false], ['-1', false], ['80,abc', false], ['80.5', false], [',', false], ['', false],
    ['1,2,3,4,5,6,7,8,9,10,11', false], ['443', true], ['80, 443 ,8443', true],
  ])('MONITOR_ALLOWED_PORTS=%j valid=%s', (v, ok) => {
    const run = (): unknown => parseConfig({ ...valid, MONITOR_ALLOWED_PORTS: v });
    if (ok) expect(run()).toBeTruthy();
    else expect(run).toThrow(/MONITOR_ALLOWED_PORTS/);
  });

  it('default timeout may not exceed the max', () => {
    expect(() => parseConfig({ ...valid, MONITOR_DEFAULT_TIMEOUT_MS: '20000', MONITOR_MAX_TIMEOUT_MS: '10000' })).toThrow(/MONITOR_DEFAULT_TIMEOUT_MS/);
  });

  it('monitor worker: defaults, ports, no private targets by default', () => {
    expect(parseMonitorWorkerConfig(mon)).toMatchObject({
      allowPrivateTargets: false, allowedPorts: [80, 443], maxRedirects: 3, bodyCapBytes: 262_144, perHostConcurrency: 2, abuseUrl: null,
    });
  });

  it('monitor worker: the private-target test flag is REFUSED in production', () => {
    expect(() => parseMonitorWorkerConfig({ ...prod, ALLOW_PRIVATE_TARGETS: 'true' })).toThrow(/ALLOW_PRIVATE_TARGETS/);
    expect(parseMonitorWorkerConfig({ ...mon, ALLOW_PRIVATE_TARGETS: 'true' }).allowPrivateTargets).toBe(true);
  });

  it('monitor worker: production needs https abuse URL; lease must outlive the timeout cap; bounds enforced', () => {
    expect(() => parseMonitorWorkerConfig({ ...prod, MONITOR_ABUSE_URL: undefined })).toThrow(/MONITOR_ABUSE_URL/);
    expect(() => parseMonitorWorkerConfig({ ...prod, MONITOR_ABUSE_URL: 'http://signal.example.com/abuse' })).toThrow(/MONITOR_ABUSE_URL/);
    expect(parseMonitorWorkerConfig(prod).abuseUrl).toBe('https://signal.example.com/abuse');
    expect(() => parseMonitorWorkerConfig({ ...mon, MONITOR_LEASE_MS: '10000' })).toThrow(/MONITOR_LEASE_MS/);
    expect(() => parseMonitorWorkerConfig({ ...mon, MONITOR_MAX_REDIRECTS: '50' })).toThrow(/MONITOR_MAX_REDIRECTS/);
    expect(() => parseMonitorWorkerConfig({ ...mon, MONITOR_BODY_CAP_BYTES: '999999999' })).toThrow(/MONITOR_BODY_CAP_BYTES/);
  });

  it('monitor worker: error text never carries the secret value', () => {
    try {
      parseMonitorWorkerConfig({ APP_ENV: 'test', MONITOR_DATABASE_URL: 'nope-CANARYPW' });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).not.toContain('CANARYPW');
    }
  });
});
