import { z } from 'zod';
import type { DetectSettings } from './detect';
import { normalizeEmail } from './alerts';
import { PermanentError } from './errors';

export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];
export type Env = Readonly<Record<string, string | undefined>>;

const appEnv = z.enum(APP_ENVS);
const boolStr = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const int = (min: number, max: number, def: number) => z.coerce.number().int().min(min).max(max).default(def);
const csv = z.string().default('localhost,127.0.0.1,::1').transform((s) =>
  s.split(',').map((x) => x.trim().toLowerCase()).filter((x) => x.length > 0),
);
const dbUrl = z.string().refine((v) => /^postgres(ql)?:\/\//.test(v), 'postgres url');
// ≥32 chars: HMAC key for alert tokens (verify/mute). No default.
const secret = z.string().min(32).max(200).optional();
const urlBase = z.url().transform((u) => u.replace(/\/+$/, ''));
// Ports a monitor URL may use (spec: {80,443}, config). Both the API (static check) and the runner (every hop) read it.
const portList = z.string().default('80,443').transform((v, ctx) => {
  const ports = v.split(',').map((x) => x.trim()).filter((x) => x.length > 0).map(Number);
  if (ports.length === 0 || ports.length > 10 || ports.some((n) => !Number.isInteger(n) || n < 1 || n > 65535)) {
    ctx.addIssue({ code: 'custom', message: 'port list' });
    return z.NEVER;
  }
  return ports;
});
// Browser origins allowed to call the dashboard API. Exact `scheme://host[:port]`; no wildcard, no path.
const originList = z.string().default('').transform((v, ctx) => {
  const origins = v.split(',').map((x) => x.trim()).filter((x) => x.length > 0);
  if (origins.length > 10 || !origins.every((o) => URL.canParse(o) && /^https?:$/.test(new URL(o).protocol) && new URL(o).origin === o)) {
    ctx.addIssue({ code: 'custom', message: 'origin list' });
    return z.NEVER;
  }
  return origins;
});
// Reverse proxies whose X-Forwarded-For is believed (IP or CIDR). Empty = trust none: the peer address is the client.
// Anything broader than /8 would let a direct caller forge its address and dodge the per-IP limits.
const proxyList = z.string().default('').transform((v, ctx) => {
  const list = v.split(',').map((x) => x.trim()).filter((x) => x.length > 0);
  const narrow = (e: string): boolean =>
    z.ipv4().safeParse(e).success || z.ipv6().safeParse(e).success ||
    ((z.cidrv4().safeParse(e).success || z.cidrv6().safeParse(e).success) && Number(e.split('/')[1]) >= 8);
  if (list.length > 20 || !list.every(narrow)) {
    ctx.addIssue({ code: 'custom', message: 'proxy list: IP addresses or CIDR ranges of /8 or narrower' });
    return z.NEVER;
  }
  return list;
});
// DNS servers the monitor asks, for machines where Node picks a dead one. Empty = the system's. Answers are checked either way.
const dnsServerList = z.string().default('').transform((v, ctx) => {
  const list = v.split(',').map((x) => x.trim()).filter((x) => x.length > 0);
  if (list.length > 4 || !list.every((e) => z.ipv4().safeParse(e).success || z.ipv6().safeParse(e).success)) {
    ctx.addIssue({ code: 'custom', message: 'up to four DNS server IP addresses' });
    return z.NEVER;
  }
  return list;
});
const emailProvider = z.enum(['smtp', 'resend']).default('smtp');
const logLevel = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info');

// No secret defaults. Test-only flags refuse boot in production.
const common = {
  APP_ENV: appEnv,
  DB_ALLOWED_HOSTS: csv,
  ALLOW_PRIVATE_TARGETS: boolStr,
  LOG_LEVEL: logLevel,
};

function refuseTestFlagsInProd(v: { APP_ENV: AppEnv; ALLOW_PRIVATE_TARGETS: boolean }, ctx: z.RefinementCtx): void {
  if (v.APP_ENV === 'production' && v.ALLOW_PRIVATE_TARGETS) {
    ctx.addIssue({ code: 'custom', path: ['ALLOW_PRIVATE_TARGETS'], message: 'forbidden in production' });
  }
}

const runtimeSchema = z.object({
  ...common,
  DATABASE_URL: dbUrl,
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: int(1, 65535, 3001),
  DB_POOL_MAX: int(1, 100, 10),
  DB_CONNECT_TIMEOUT_MS: int(100, 60_000, 5000),
  HTTP_BODY_LIMIT_BYTES: int(1024, 10_485_760, 65_536),
  TRUSTED_PROXIES: proxyList,
  DASHBOARD_ORIGINS: originList,
  SHUTDOWN_TIMEOUT_MS: int(100, 120_000, 10_000),
  // Supabase Auth: issuer = <SUPABASE_URL>/auth/v1, JWKS = <issuer>/.well-known/jwks.json. No secrets needed.
  SUPABASE_URL: z.url(),
  AUTH_AUDIENCE: z.string().min(1).default('authenticated'),
  AUTH_CLOCK_SKEW_SECONDS: int(0, 300, 30),
  AUTH_JWKS_TIMEOUT_MS: int(100, 30_000, 5000),
  AUTH_JWKS_CACHE_MAX_AGE_MS: int(1000, 86_400_000, 600_000),
  AUTH_JWKS_COOLDOWN_MS: int(0, 3_600_000, 30_000),
  RATE_LIMIT_IP_PER_MINUTE: int(1, 100_000, 300),
  RATE_LIMIT_USER_PER_MINUTE: int(1, 100_000, 600),
  RATE_LIMIT_MAX_KEYS: int(100, 1_000_000, 10_000),
  RATE_LIMIT_KEY_CREATE_PER_MINUTE: int(1, 1000, 10),
  MAX_PROJECTS_PER_USER: int(1, 1000, 10),
  RATE_LIMIT_INGEST_IP_PER_MINUTE: int(1, 1_000_000, 600),
  RATE_LIMIT_INGEST_KEY_PER_MINUTE: int(1, 1_000_000, 1200),
  INGEST_DELIVERIES_PER_DAY: int(1, 100_000_000, 10_000),
  MAX_EVENT_TYPES_PER_PROJECT: int(1, 10_000, 200),
  INGEST_MAX_DB_WAITING: int(0, 10_000, 20),
  INGEST_RETRY_AFTER_SECONDS: int(1, 3600, 5),
  // Alerts (P1.6). Secrets optional outside production: without them the alert routes fail closed (503).
  ALERT_TOKEN_SECRET: secret,
  // Bounce/complaint webhook exists only for providers that push them (Resend). SMTP has no feed → secret optional.
  EMAIL_PROVIDER: emailProvider,
  EMAIL_WEBHOOK_SECRET: z.string().min(8).max(200).optional(),
  EMAIL_WEBHOOK_TOLERANCE_SECONDS: int(30, 3600, 300),
  ALERT_MAX_RECIPIENTS_PER_PROJECT: int(1, 100, 5),
  ALERT_VERIFY_TTL_MS: int(60_000, 604_800_000, 172_800_000),
  ALERT_VERIFY_MAX_PER_DAY: int(1, 20, 3),
  RATE_LIMIT_RECIPIENT_PER_MINUTE: int(1, 1000, 10),
  RATE_LIMIT_TEST_ALERT_PER_MINUTE: int(1, 100, 3),
  RATE_LIMIT_PUBLIC_PER_MINUTE: int(1, 100_000, 60),
  // Monitors (P1.7)
  MONITORS_PER_PROJECT: int(1, 100, 10),
  MONITOR_MIN_INTERVAL_S: int(60, 86_400, 60),
  MONITOR_DEFAULT_TIMEOUT_MS: int(100, 30_000, 10_000),
  MONITOR_MAX_TIMEOUT_MS: int(100, 30_000, 30_000),
  MONITOR_ALLOWED_PORTS: portList,
  RATE_LIMIT_MONITOR_PER_MINUTE: int(1, 1000, 10),
  RATE_LIMIT_STEP_RULE_PER_MINUTE: int(1, 1000, 20),
  // Self-health (P1.10). Without METRICS_TOKEN the /internal routes do not exist.
  METRICS_TOKEN: secret,
  READY_MAX_JOB_LAG_MS: int(1000, 86_400_000, 300_000),
  HEARTBEAT_STALE_MS: int(5000, 3_600_000, 60_000),
  // Readiness (P1.11): how far back "recent" reaches.
  READINESS_WINDOW_HOURS: int(1, 720, 168),
}).superRefine(refuseTestFlagsInProd).superRefine((v, ctx) => {
  if (v.MONITOR_DEFAULT_TIMEOUT_MS > v.MONITOR_MAX_TIMEOUT_MS) ctx.addIssue({ code: 'custom', path: ['MONITOR_DEFAULT_TIMEOUT_MS'], message: 'above max' });
  if (v.APP_ENV !== 'development' && v.APP_ENV !== 'test' && !v.SUPABASE_URL.startsWith('https://')) {
    ctx.addIssue({ code: 'custom', path: ['SUPABASE_URL'], message: 'https required' });
  }
  if (v.APP_ENV !== 'development' && v.APP_ENV !== 'test' && v.DASHBOARD_ORIGINS.some((o) => !o.startsWith('https://'))) {
    ctx.addIssue({ code: 'custom', path: ['DASHBOARD_ORIGINS'], message: 'https required' });
  }
  if (v.APP_ENV === 'production') {
    const need = v.EMAIL_PROVIDER === 'resend' ? (['ALERT_TOKEN_SECRET', 'EMAIL_WEBHOOK_SECRET'] as const) : (['ALERT_TOKEN_SECRET'] as const);
    for (const k of need) {
      if (v[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required in production' });
    }
  }
});

const num = (min: number, max: number, def: number) => z.coerce.number().min(min).max(max).default(def);

// Worker (apps/worker): connects as role worker_core via its own URL. Same fail-fast rules.
const workerSchema = z.object({
  ...common,
  WORKER_DATABASE_URL: dbUrl,
  // Serverless tick (docs/hosting-vercel.md): a scheduler calls the tick address with this bearer secret. Unset = the tick refuses (503).
  TICK_SECRET: secret,
  TICK_BUDGET_MS: int(1000, 250_000, 25_000),
  DB_POOL_MAX: int(1, 100, 10),
  DB_CONNECT_TIMEOUT_MS: int(100, 60_000, 5000),
  SHUTDOWN_TIMEOUT_MS: int(100, 120_000, 10_000),
  WORKER_POLL_INTERVAL_MS: int(10, 60_000, 1000),
  WORKER_LEASE_MS: int(1000, 3_600_000, 60_000),
  WORKER_DETECT_CONCURRENCY: int(1, 64, 4),
  JOB_BACKOFF_BASE_MS: int(10, 3_600_000, 1000),
  JOB_BACKOFF_CAP_MS: int(100, 86_400_000, 300_000),
  SWEEP_INTERVAL_MS: int(100, 3_600_000, 30_000),
  SWEEP_BATCH: int(1, 1000, 200),
  SWEEP_MAX_BATCHES: int(1, 100, 10),
  SWEEP_MAX_AGE_MS: int(60_000, 31_536_000_000, 604_800_000),
  INCOMPLETE_GRACE_MS: int(0, 86_400_000, 60_000),
  INCOMPLETE_DEFAULT_DEADLINE_MS: int(1000, 86_400_000, 300_000),
  INCOMPLETE_TIMEOUT_MULTIPLIER: num(1, 100, 3),
  SLOW_RATIO: num(0.1, 1, 0.8),
  OUTBOUND_SLOW_MS: int(100, 600_000, 5000),
  // Alerts (P1.6). Planning needs no secrets. The mail consumer starts only when ALL mail settings are present
  // (required in production): otherwise `mail` jobs wait, queued, and boot logs it.
  ALERT_TOKEN_SECRET: secret,
  EMAIL_PROVIDER: emailProvider,
  // smtp (default; MVP = Gmail + App Password): no defaults for host/user/pass, all explicit.
  SMTP_HOST: z.string().min(1).max(253).optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USER: z.string().min(1).max(320).optional(),
  SMTP_PASS: z.string().min(8).max(300).optional(),
  // starttls = port 587 (required upgrade, never plaintext). implicit = port 465. none = local test servers only.
  SMTP_TLS: z.enum(['starttls', 'implicit', 'none']).default('starttls'),
  RESEND_API_KEY: z.string().min(8).max(300).optional(),
  EMAIL_FROM: z.string().optional(),
  PUBLIC_API_URL: urlBase.optional(),
  DASHBOARD_URL: urlBase.optional(),
  RESEND_API_URL: urlBase.default('https://api.resend.com'),
  EMAIL_SEND_TIMEOUT_MS: int(500, 60_000, 10_000),
  ALERT_COOLDOWN_MS: int(0, 604_800_000, 3_600_000),
  ALERT_PROJECT_DAILY_CAP: int(1, 10_000, 50),
  ALERT_GLOBAL_DAILY_CAP: int(1, 1_000_000, 100),
  ALERT_CAP_DEFER_MS: int(1000, 86_400_000, 900_000),
  ALERT_BREAKER_FAILURES: int(1, 100, 5),
  ALERT_BREAKER_OPEN_MS: int(1000, 3_600_000, 60_000),
  WORKER_ALERT_CONCURRENCY: int(1, 64, 4),
  WORKER_MAIL_CONCURRENCY: int(1, 16, 2),
  WORKER_MONITOR_CONCURRENCY: int(1, 64, 4),
  // Upkeep + self-health (P1.10).
  RETENTION_DAYS: int(1, 3650, 30),
  RETENTION_INCIDENT_DAYS: int(1, 3650, 90),
  RETENTION_BATCH: int(1, 5000, 5000),
  RETENTION_MAX_BATCHES: int(1, 1000, 20),
  RETENTION_PAUSE_MS: int(0, 60_000, 200),
  MAINTENANCE_INTERVAL_MS: int(1000, 86_400_000, 300_000),
  HEARTBEAT_INTERVAL_MS: int(1000, 600_000, 10_000),
  STALE_OUTBOX_MS: int(60_000, 604_800_000, 3_600_000),
  // Account deletion: removes the sign-in record. The ONLY place the service-role key is used; never in the API or
  // the dashboard.
  SUPABASE_URL: urlBase.optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).max(500).optional(),
  AUTH_ADMIN_TIMEOUT_MS: int(500, 60_000, 10_000),
  READINESS_WINDOW_HOURS: int(1, 720, 168),
  READINESS_DEBOUNCE_MS: int(0, 3_600_000, 30_000),
}).superRefine(refuseTestFlagsInProd).superRefine((v, ctx) => {
  const admin = [v.SUPABASE_URL, v.SUPABASE_SERVICE_ROLE_KEY].filter((x) => x !== undefined).length;
  if (admin === 1 || (admin === 0 && v.APP_ENV === 'production')) {
    for (const k of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] as const) {
      if (v[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required to delete accounts' });
    }
  }
  if (v.APP_ENV !== 'development' && v.APP_ENV !== 'test' && v.SUPABASE_URL !== undefined && !v.SUPABASE_URL.startsWith('https://')) {
    ctx.addIssue({ code: 'custom', path: ['SUPABASE_URL'], message: 'https required' });
  }
  const providerKeys = v.EMAIL_PROVIDER === 'smtp'
    ? (['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS'] as const)
    : (['RESEND_API_KEY'] as const);
  const mailKeys = ['ALERT_TOKEN_SECRET', 'EMAIL_FROM', 'PUBLIC_API_URL', 'DASHBOARD_URL', ...providerKeys] as const;
  const anyKey = [...mailKeys, 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'RESEND_API_KEY'] as const;
  if (anyKey.some((k) => v[k] !== undefined) || v.APP_ENV === 'production') {
    for (const k of mailKeys) if (v[k] === undefined) ctx.addIssue({ code: 'custom', path: [k], message: 'required for email alerts' });
  }
  if (v.EMAIL_FROM !== undefined && normalizeEmail(v.EMAIL_FROM) === null) ctx.addIssue({ code: 'custom', path: ['EMAIL_FROM'], message: 'bad address' });
  const devLike = v.APP_ENV === 'development' || v.APP_ENV === 'test';
  if (!devLike) {
    const urls = v.EMAIL_PROVIDER === 'resend' ? (['PUBLIC_API_URL', 'DASHBOARD_URL', 'RESEND_API_URL'] as const) : (['PUBLIC_API_URL', 'DASHBOARD_URL'] as const);
    for (const k of urls) {
      const u = v[k];
      if (u !== undefined && !u.startsWith('https://')) ctx.addIssue({ code: 'custom', path: [k], message: 'https required' });
    }
    if (v.SMTP_TLS === 'none') ctx.addIssue({ code: 'custom', path: ['SMTP_TLS'], message: 'plaintext smtp forbidden outside dev/test' });
  }
});

// Monitor runner (apps/worker, SEPARATE process): connects as worker_monitor, the only role that touches customer URLs.
// Egress filtering (deny private + metadata ranges) is a network-layer control of the deploy phase; safeFetch is layer 1.
const monitorWorkerSchema = z.object({
  ...common,
  MONITOR_DATABASE_URL: dbUrl,
  // Serverless tick (docs/hosting-vercel.md): a scheduler calls the tick address with this bearer secret. Unset = the tick refuses (503).
  TICK_SECRET: secret,
  TICK_BUDGET_MS: int(1000, 250_000, 25_000),
  DB_POOL_MAX: int(1, 100, 5),
  DB_CONNECT_TIMEOUT_MS: int(100, 60_000, 5000),
  SHUTDOWN_TIMEOUT_MS: int(100, 120_000, 35_000),
  MONITOR_POLL_INTERVAL_MS: int(100, 60_000, 1000),
  MONITOR_LEASE_MS: int(35_000, 3_600_000, 60_000), // > the 30 s timeout cap: a live check never loses its lease
  MONITOR_CLAIM_BATCH: int(1, 500, 20),
  MONITOR_CONCURRENCY: int(1, 500, 20),
  MONITOR_PER_HOST_CONCURRENCY: int(1, 20, 2),
  HEARTBEAT_INTERVAL_MS: int(1000, 600_000, 10_000),
  MONITOR_HOST_WAIT_MS: int(100, 120_000, 15_000),
  MONITOR_MAX_CLAIMS: int(1, 10, 3),
  MONITOR_ALLOWED_PORTS: portList,
  MONITOR_DNS_TIMEOUT_MS: int(100, 30_000, 3000),
  MONITOR_DNS_SERVERS: dnsServerList,
  MONITOR_CONNECT_TIMEOUT_MS: int(100, 30_000, 5000),
  MONITOR_TLS_TIMEOUT_MS: int(100, 30_000, 5000),
  MONITOR_FIRST_BYTE_TIMEOUT_MS: int(100, 30_000, 10_000),
  MONITOR_MAX_REDIRECTS: int(0, 5, 3),
  MONITOR_MAX_ADDRESSES: int(1, 16, 8),
  MONITOR_BODY_CAP_BYTES: int(1024, 262_144, 262_144),
  MONITOR_BLOCK_DELAY_MS: int(0, 5000, 300),
  MONITOR_ABUSE_URL: urlBase.optional(), // contact page for target owners; in the User-Agent
}).superRefine(refuseTestFlagsInProd).superRefine((v, ctx) => {
  if (v.APP_ENV === 'production' && v.MONITOR_ABUSE_URL === undefined) ctx.addIssue({ code: 'custom', path: ['MONITOR_ABUSE_URL'], message: 'required in production' });
  if (v.APP_ENV !== 'development' && v.APP_ENV !== 'test' && v.MONITOR_ABUSE_URL !== undefined && !v.MONITOR_ABUSE_URL.startsWith('https://')) {
    ctx.addIssue({ code: 'custom', path: ['MONITOR_ABUSE_URL'], message: 'https required' });
  }
});

const migratorSchema = z.object({ ...common, MIGRATOR_DATABASE_URL: dbUrl }).superRefine(refuseTestFlagsInProd);

export interface Config {
  appEnv: AppEnv;
  logLevel: z.infer<typeof logLevel>;
  databaseUrl: string;
  host: string;
  port: number;
  dbPoolMax: number;
  dbConnectTimeoutMs: number;
  dbAllowedHosts: readonly string[];
  allowPrivateTargets: boolean;
  bodyLimitBytes: number;
  dashboardOrigins: readonly string[];
  trustedProxies: readonly string[];
  shutdownTimeoutMs: number;
  authIssuer: string;
  authJwksUrl: string;
  authAudience: string;
  authClockSkewSeconds: number;
  authJwksTimeoutMs: number;
  authJwksCacheMaxAgeMs: number;
  authJwksCooldownMs: number;
  rateLimitIpPerMinute: number;
  rateLimitUserPerMinute: number;
  rateLimitMaxKeys: number;
  rateLimitKeyCreatePerMinute: number;
  maxProjectsPerUser: number;
  rateLimitIngestIpPerMinute: number;
  rateLimitIngestKeyPerMinute: number;
  ingestDeliveriesPerDay: number;
  maxEventTypesPerProject: number;
  ingestMaxDbWaiting: number;
  ingestRetryAfterSeconds: number;
  alertTokenSecret: string | null;
  emailWebhookSecret: string | null;
  emailWebhookToleranceSeconds: number;
  alertMaxRecipientsPerProject: number;
  alertVerifyTtlMs: number;
  alertVerifyMaxPerDay: number;
  rateLimitRecipientPerMinute: number;
  rateLimitTestAlertPerMinute: number;
  rateLimitPublicPerMinute: number;
  monitorsPerProject: number;
  monitorMinIntervalS: number;
  monitorDefaultTimeoutMs: number;
  monitorMaxTimeoutMs: number;
  monitorAllowedPorts: readonly number[];
  rateLimitMonitorPerMinute: number;
  rateLimitStepRulePerMinute: number;
  /** Bearer token of the /internal routes; null = routes not registered. */
  metricsToken: string | null;
  readyMaxJobLagMs: number;
  heartbeatStaleMs: number;
  readinessWindowMs: number;
}

export interface MaintenanceSettings {
  intervalMs: number;
  days: number;
  incidentDays: number;
  batch: number;
  maxBatches: number;
  pauseMs: number;
  staleOutboxMs: number;
}

export interface WorkerConfig {
  appEnv: AppEnv;
  logLevel: z.infer<typeof logLevel>;
  databaseUrl: string;
  dbPoolMax: number;
  dbConnectTimeoutMs: number;
  dbAllowedHosts: readonly string[];
  shutdownTimeoutMs: number;
  pollIntervalMs: number;
  leaseMs: number;
  detectConcurrency: number;
  /** Serverless tick: bearer secret of the tick address (null = the tick refuses) and how long one tick may claim work. */
  tickSecret: string | null;
  tickBudgetMs: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  sweepIntervalMs: number;
  sweepBatch: number;
  sweepMaxBatches: number;
  sweepMaxAgeMs: number;
  detect: DetectSettings;
  alertConcurrency: number;
  mailConcurrency: number;
  monitorConcurrency: number;
  alerts: AlertSettings;
  /** null → mail consumer disabled (planning still runs; mails wait queued). */
  mail: MailSettings | null;
  maintenance: MaintenanceSettings;
  heartbeatIntervalMs: number;
  readiness: { windowMs: number; debounceMs: number };
  /** Auth-provider admin access for account deletion; null = not configured (dev/test only). */
  authAdmin: { url: string; serviceRoleKey: string; timeoutMs: number } | null;
}

export interface AlertSettings {
  cooldownMs: number;
  projectDailyCap: number;
  globalDailyCap: number;
  capDeferMs: number;
  breakerFailures: number;
  breakerOpenMs: number;
}

export type SmtpTls = 'starttls' | 'implicit' | 'none';

/** Provider-specific part of the mail settings. Add a provider = add a variant + a sender (apps/worker/src/alerts). */
export type MailProvider =
  | { kind: 'smtp'; host: string; port: number; user: string; pass: string; tls: SmtpTls }
  | { kind: 'resend'; apiUrl: string; apiKey: string };

export interface MailSettings {
  provider: MailProvider;
  /** Bare address; display name comes from PRODUCT.emailSenderName. */
  fromAddress: string;
  tokenSecret: string;
  publicApiUrl: string;
  dashboardUrl: string;
  timeoutMs: number;
}

export interface MonitorWorkerConfig {
  appEnv: AppEnv;
  logLevel: z.infer<typeof logLevel>;
  databaseUrl: string;
  dbPoolMax: number;
  dbConnectTimeoutMs: number;
  dbAllowedHosts: readonly string[];
  shutdownTimeoutMs: number;
  /** TEST ONLY: refused in production at boot. */
  allowPrivateTargets: boolean;
  pollIntervalMs: number;
  leaseMs: number;
  claimBatch: number;
  /** Serverless tick: bearer secret of the tick address (null = the tick refuses) and how long one tick may claim work. */
  tickSecret: string | null;
  tickBudgetMs: number;
  concurrency: number;
  perHostConcurrency: number;
  hostWaitMs: number;
  maxClaims: number;
  allowedPorts: readonly number[];
  dnsTimeoutMs: number;
  dnsServers: readonly string[];
  connectTimeoutMs: number;
  tlsTimeoutMs: number;
  firstByteTimeoutMs: number;
  maxRedirects: number;
  maxAddresses: number;
  bodyCapBytes: number;
  blockedDelayMs: number;
  abuseUrl: string | null;
  heartbeatIntervalMs: number;
}

export interface MigratorConfig {
  appEnv: AppEnv;
  migratorDatabaseUrl: string;
  dbAllowedHosts: readonly string[];
}

// Error lists keys + zod codes only: never values (could be secrets).
function fail(error: z.ZodError): never {
  const issues = error.issues.map((i) => `${i.path.join('.')}: ${i.code}`).join(', ');
  throw new PermanentError('invalid_config', { message: `Invalid config: ${issues}` });
}

export function parseConfig(env: Env): Config {
  const r = runtimeSchema.safeParse(env);
  if (!r.success) return fail(r.error);
  const v = r.data;
  const issuer = `${v.SUPABASE_URL.replace(/\/+$/, '')}/auth/v1`;
  return {
    appEnv: v.APP_ENV, logLevel: v.LOG_LEVEL, databaseUrl: v.DATABASE_URL, host: v.HOST, port: v.PORT,
    dbPoolMax: v.DB_POOL_MAX, dbConnectTimeoutMs: v.DB_CONNECT_TIMEOUT_MS, dbAllowedHosts: v.DB_ALLOWED_HOSTS,
    allowPrivateTargets: v.ALLOW_PRIVATE_TARGETS, bodyLimitBytes: v.HTTP_BODY_LIMIT_BYTES, trustedProxies: v.TRUSTED_PROXIES, dashboardOrigins: v.DASHBOARD_ORIGINS,
    shutdownTimeoutMs: v.SHUTDOWN_TIMEOUT_MS,
    authIssuer: issuer, authJwksUrl: `${issuer}/.well-known/jwks.json`, authAudience: v.AUTH_AUDIENCE,
    authClockSkewSeconds: v.AUTH_CLOCK_SKEW_SECONDS, authJwksTimeoutMs: v.AUTH_JWKS_TIMEOUT_MS,
    authJwksCacheMaxAgeMs: v.AUTH_JWKS_CACHE_MAX_AGE_MS, authJwksCooldownMs: v.AUTH_JWKS_COOLDOWN_MS,
    rateLimitIpPerMinute: v.RATE_LIMIT_IP_PER_MINUTE, rateLimitUserPerMinute: v.RATE_LIMIT_USER_PER_MINUTE,
    rateLimitMaxKeys: v.RATE_LIMIT_MAX_KEYS,
    rateLimitKeyCreatePerMinute: v.RATE_LIMIT_KEY_CREATE_PER_MINUTE, maxProjectsPerUser: v.MAX_PROJECTS_PER_USER,
    rateLimitIngestIpPerMinute: v.RATE_LIMIT_INGEST_IP_PER_MINUTE, rateLimitIngestKeyPerMinute: v.RATE_LIMIT_INGEST_KEY_PER_MINUTE,
    ingestDeliveriesPerDay: v.INGEST_DELIVERIES_PER_DAY, maxEventTypesPerProject: v.MAX_EVENT_TYPES_PER_PROJECT,
    ingestMaxDbWaiting: v.INGEST_MAX_DB_WAITING, ingestRetryAfterSeconds: v.INGEST_RETRY_AFTER_SECONDS,
    alertTokenSecret: v.ALERT_TOKEN_SECRET ?? null, emailWebhookSecret: v.EMAIL_WEBHOOK_SECRET ?? null,
    emailWebhookToleranceSeconds: v.EMAIL_WEBHOOK_TOLERANCE_SECONDS, alertMaxRecipientsPerProject: v.ALERT_MAX_RECIPIENTS_PER_PROJECT,
    alertVerifyTtlMs: v.ALERT_VERIFY_TTL_MS, alertVerifyMaxPerDay: v.ALERT_VERIFY_MAX_PER_DAY,
    rateLimitRecipientPerMinute: v.RATE_LIMIT_RECIPIENT_PER_MINUTE, rateLimitTestAlertPerMinute: v.RATE_LIMIT_TEST_ALERT_PER_MINUTE,
    rateLimitPublicPerMinute: v.RATE_LIMIT_PUBLIC_PER_MINUTE,
    monitorsPerProject: v.MONITORS_PER_PROJECT, monitorMinIntervalS: v.MONITOR_MIN_INTERVAL_S, monitorDefaultTimeoutMs: v.MONITOR_DEFAULT_TIMEOUT_MS,
    monitorMaxTimeoutMs: v.MONITOR_MAX_TIMEOUT_MS, monitorAllowedPorts: v.MONITOR_ALLOWED_PORTS, rateLimitMonitorPerMinute: v.RATE_LIMIT_MONITOR_PER_MINUTE, rateLimitStepRulePerMinute: v.RATE_LIMIT_STEP_RULE_PER_MINUTE,
    metricsToken: v.METRICS_TOKEN ?? null, readyMaxJobLagMs: v.READY_MAX_JOB_LAG_MS, heartbeatStaleMs: v.HEARTBEAT_STALE_MS,
    readinessWindowMs: v.READINESS_WINDOW_HOURS * 3_600_000,
  };
}

export function parseWorkerConfig(env: Env): WorkerConfig {
  const r = workerSchema.safeParse(env);
  if (!r.success) return fail(r.error);
  const v = r.data;
  return {
    appEnv: v.APP_ENV, logLevel: v.LOG_LEVEL, databaseUrl: v.WORKER_DATABASE_URL, dbPoolMax: v.DB_POOL_MAX,
    dbConnectTimeoutMs: v.DB_CONNECT_TIMEOUT_MS, dbAllowedHosts: v.DB_ALLOWED_HOSTS, shutdownTimeoutMs: v.SHUTDOWN_TIMEOUT_MS,
    tickSecret: v.TICK_SECRET ?? null, tickBudgetMs: v.TICK_BUDGET_MS,
    pollIntervalMs: v.WORKER_POLL_INTERVAL_MS, leaseMs: v.WORKER_LEASE_MS, detectConcurrency: v.WORKER_DETECT_CONCURRENCY,
    backoffBaseMs: v.JOB_BACKOFF_BASE_MS, backoffCapMs: v.JOB_BACKOFF_CAP_MS,
    sweepIntervalMs: v.SWEEP_INTERVAL_MS, sweepBatch: v.SWEEP_BATCH, sweepMaxBatches: v.SWEEP_MAX_BATCHES, sweepMaxAgeMs: v.SWEEP_MAX_AGE_MS,
    detect: {
      slowRatio: v.SLOW_RATIO, outboundSlowMs: v.OUTBOUND_SLOW_MS, incompleteDefaultDeadlineMs: v.INCOMPLETE_DEFAULT_DEADLINE_MS,
      incompleteTimeoutMultiplier: v.INCOMPLETE_TIMEOUT_MULTIPLIER, incompleteGraceMs: v.INCOMPLETE_GRACE_MS,
    },
    alertConcurrency: v.WORKER_ALERT_CONCURRENCY, mailConcurrency: v.WORKER_MAIL_CONCURRENCY, monitorConcurrency: v.WORKER_MONITOR_CONCURRENCY,
    alerts: {
      cooldownMs: v.ALERT_COOLDOWN_MS, projectDailyCap: v.ALERT_PROJECT_DAILY_CAP, globalDailyCap: v.ALERT_GLOBAL_DAILY_CAP,
      capDeferMs: v.ALERT_CAP_DEFER_MS, breakerFailures: v.ALERT_BREAKER_FAILURES, breakerOpenMs: v.ALERT_BREAKER_OPEN_MS,
    },
    mail: parseMail(v),
    maintenance: {
      intervalMs: v.MAINTENANCE_INTERVAL_MS, days: v.RETENTION_DAYS, incidentDays: v.RETENTION_INCIDENT_DAYS, batch: v.RETENTION_BATCH,
      maxBatches: v.RETENTION_MAX_BATCHES, pauseMs: v.RETENTION_PAUSE_MS, staleOutboxMs: v.STALE_OUTBOX_MS,
    },
    heartbeatIntervalMs: v.HEARTBEAT_INTERVAL_MS,
    readiness: { windowMs: v.READINESS_WINDOW_HOURS * 3_600_000, debounceMs: v.READINESS_DEBOUNCE_MS },
    authAdmin: v.SUPABASE_URL === undefined || v.SUPABASE_SERVICE_ROLE_KEY === undefined
      ? null
      : { url: v.SUPABASE_URL, serviceRoleKey: v.SUPABASE_SERVICE_ROLE_KEY, timeoutMs: v.AUTH_ADMIN_TIMEOUT_MS },
  };
}

function parseMail(v: z.infer<typeof workerSchema>): MailSettings | null {
  if (v.ALERT_TOKEN_SECRET === undefined || v.EMAIL_FROM === undefined || v.PUBLIC_API_URL === undefined || v.DASHBOARD_URL === undefined) return null;
  let provider: MailProvider;
  if (v.EMAIL_PROVIDER === 'smtp') {
    if (v.SMTP_HOST === undefined || v.SMTP_PORT === undefined || v.SMTP_USER === undefined || v.SMTP_PASS === undefined) return null;
    provider = { kind: 'smtp', host: v.SMTP_HOST, port: v.SMTP_PORT, user: v.SMTP_USER, pass: v.SMTP_PASS, tls: v.SMTP_TLS };
  } else {
    if (v.RESEND_API_KEY === undefined) return null;
    provider = { kind: 'resend', apiUrl: v.RESEND_API_URL, apiKey: v.RESEND_API_KEY };
  }
  return {
    provider, fromAddress: normalizeEmail(v.EMAIL_FROM) ?? v.EMAIL_FROM, tokenSecret: v.ALERT_TOKEN_SECRET,
    publicApiUrl: v.PUBLIC_API_URL, dashboardUrl: v.DASHBOARD_URL, timeoutMs: v.EMAIL_SEND_TIMEOUT_MS,
  };
}

export function parseMonitorWorkerConfig(env: Env): MonitorWorkerConfig {
  const r = monitorWorkerSchema.safeParse(env);
  if (!r.success) return fail(r.error);
  const v = r.data;
  return {
    appEnv: v.APP_ENV, logLevel: v.LOG_LEVEL, databaseUrl: v.MONITOR_DATABASE_URL, dbPoolMax: v.DB_POOL_MAX, dbConnectTimeoutMs: v.DB_CONNECT_TIMEOUT_MS,
    dbAllowedHosts: v.DB_ALLOWED_HOSTS, shutdownTimeoutMs: v.SHUTDOWN_TIMEOUT_MS, allowPrivateTargets: v.ALLOW_PRIVATE_TARGETS,
    tickSecret: v.TICK_SECRET ?? null, tickBudgetMs: v.TICK_BUDGET_MS,
    pollIntervalMs: v.MONITOR_POLL_INTERVAL_MS, leaseMs: v.MONITOR_LEASE_MS, claimBatch: v.MONITOR_CLAIM_BATCH, concurrency: v.MONITOR_CONCURRENCY,
    perHostConcurrency: v.MONITOR_PER_HOST_CONCURRENCY, hostWaitMs: v.MONITOR_HOST_WAIT_MS, maxClaims: v.MONITOR_MAX_CLAIMS,
    allowedPorts: v.MONITOR_ALLOWED_PORTS, dnsTimeoutMs: v.MONITOR_DNS_TIMEOUT_MS, dnsServers: v.MONITOR_DNS_SERVERS, connectTimeoutMs: v.MONITOR_CONNECT_TIMEOUT_MS,
    tlsTimeoutMs: v.MONITOR_TLS_TIMEOUT_MS, firstByteTimeoutMs: v.MONITOR_FIRST_BYTE_TIMEOUT_MS, maxRedirects: v.MONITOR_MAX_REDIRECTS,
    maxAddresses: v.MONITOR_MAX_ADDRESSES, bodyCapBytes: v.MONITOR_BODY_CAP_BYTES, blockedDelayMs: v.MONITOR_BLOCK_DELAY_MS,
    abuseUrl: v.MONITOR_ABUSE_URL ?? null, heartbeatIntervalMs: v.HEARTBEAT_INTERVAL_MS,
  };
}

export function parseMigratorConfig(env: Env): MigratorConfig {
  const r = migratorSchema.safeParse(env);
  if (!r.success) return fail(r.error);
  return { appEnv: r.data.APP_ENV, migratorDatabaseUrl: r.data.MIGRATOR_DATABASE_URL, dbAllowedHosts: r.data.DB_ALLOWED_HOSTS };
}
