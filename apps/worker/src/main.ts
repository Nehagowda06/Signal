import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSafeDb, createPool } from '@signal/db';
import { createLogger, systemClock } from '@signal/shared';
import { createAuthAdmin } from './account/auth-admin';
import { loadWorkerConfig } from './config';
import { beatCore, every, runMaintenance } from './maintenance';
import { CircuitBreaker } from './alerts/breaker';
import { mailHandler } from './alerts/send';
import { createEmailSender } from './alerts/sender';
import { alertHandler, configHandler, detectHandler, monitorHandler, readinessHandler } from './handlers';
import { createRunner, type QueueSpec } from './runner';
import { sweepIncomplete } from './sweeper';

const config = loadWorkerConfig();
const logger = createLogger({ level: config.logLevel, name: 'worker' });
if (config.appEnv !== 'production') assertSafeDb(config.databaseUrl, { appEnv: config.appEnv, allowedHosts: config.dbAllowedHosts });

const pool = createPool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  connectTimeoutMs: config.dbConnectTimeoutMs,
  applicationName: 'worker_core',
  onError: (err) => { logger.error({ err }, 'idle db client error'); },
});
const detectCtx = () => ({ now: systemClock.now(), ...config.detect });

const queues: Record<string, QueueSpec> = {
  detect: { handler: detectHandler(pool, detectCtx, config.readiness.debounceMs), concurrency: config.detectConcurrency },
  readiness: { handler: readinessHandler(pool, { clock: systemClock, windowMs: config.readiness.windowMs }), concurrency: 1 },
  config: { handler: configHandler(pool, { clock: systemClock, logger }), concurrency: 1 },
  alert: { handler: alertHandler(pool, { clock: systemClock, settings: config.alerts, logger }), concurrency: config.alertConcurrency },
  monitor: { handler: monitorHandler(pool, { clock: systemClock, logger }), concurrency: config.monitorConcurrency },
};
// Mail consumer only with a complete mail config (required in production). Without it, planning still runs and mails
// wait queued in the outbox: nothing is lost, nothing is faked.
if (config.mail) {
  const sender = createEmailSender(config.mail);
  queues.mail = {
    handler: mailHandler({
      pool, sender, clock: systemClock, logger, mail: config.mail, alerts: config.alerts,
      breaker: new CircuitBreaker(config.alerts.breakerFailures, config.alerts.breakerOpenMs),
    }),
    concurrency: config.mailConcurrency,
  };
} else {
  logger.warn('email not configured: alert mails stay queued (set ALERT_TOKEN_SECRET, EMAIL_FROM, PUBLIC_API_URL, DASHBOARD_URL + SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, or EMAIL_PROVIDER=resend + RESEND_API_KEY)');
}

const runner = createRunner({
  pool,
  clock: systemClock,
  logger,
  workerId: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  leaseMs: config.leaseMs,
  pollIntervalMs: config.pollIntervalMs,
  shutdownTimeoutMs: config.shutdownTimeoutMs,
  backoff: { baseMs: config.backoffBaseMs, capMs: config.backoffCapMs },
  queues,
});

let sweeping = false;
const sweepTimer = setInterval(() => {
  if (sweeping) return; // never overlap sweeps
  sweeping = true;
  sweepIncomplete(pool, { ctx: detectCtx(), batch: config.sweepBatch, maxBatches: config.sweepMaxBatches, maxAgeMs: config.sweepMaxAgeMs, logger, readinessDelayMs: config.readiness.debounceMs })
    .then((r) => { if (r.scanned > 0) logger.info(r, 'sweep'); })
    .catch((err: unknown) => { logger.error({ err }, 'sweep failed'); })
    .finally(() => { sweeping = false; });
}, config.sweepIntervalMs);

if (!config.authAdmin) logger.warn('account deletion: sign-in records are kept until SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set');
const authAdmin = config.authAdmin ? createAuthAdmin(config.authAdmin) : null;
const stopMaintenance = every(
  config.maintenance.intervalMs,
  () => runMaintenance({ pool, clock: systemClock, logger, settings: config.maintenance, authAdmin }),
  (err) => { logger.error({ err }, 'maintenance failed'); },
);
const stopHeartbeat = every(
  config.heartbeatIntervalMs,
  () => beatCore(pool, { queues: Object.keys(queues), now: systemClock.now() }),
  (err) => { logger.error({ err }, 'heartbeat failed'); },
);

runner.start();
logger.info('worker started');

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  clearInterval(sweepTimer);
  stopMaintenance();
  stopHeartbeat();
  const force = setTimeout(() => {
    logger.error('shutdown timeout, forcing exit');
    process.exit(1);
  }, config.shutdownTimeoutMs + 5000);
  force.unref();
  runner.stop().then(() => pool.end()).then(
    () => { process.exit(0); },
    (err: unknown) => {
      logger.error({ err }, 'shutdown failed');
      process.exit(1);
    },
  );
}
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });
