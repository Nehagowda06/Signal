import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSafeDb, beat, createPool, monitorStats } from '@signal/db';
import { createLogger, PRODUCT, systemClock } from '@signal/shared';
import { loadMonitorWorkerConfig } from './config';
import { every } from './maintenance';
import { createDnsResolver, createSafeFetch } from './monitor/safe-fetch';
import { createScheduler } from './monitor/scheduler';

// Monitor process (P1.7): scheduler + runner for API health checks. SEPARATE from the core worker: it is the only
// process that fetches customer URLs, with its own least-privilege DB role (worker_monitor). Deploy: egress-filtered
// network (private + metadata ranges denied), no cloud role, non-root, no secrets besides its own DB role URL.

const UA_VERSION = '1';
const config = loadMonitorWorkerConfig(); // fails fast
const logger = createLogger({ level: config.logLevel, name: 'monitor' });
if (config.appEnv !== 'production') assertSafeDb(config.databaseUrl, { appEnv: config.appEnv, allowedHosts: config.dbAllowedHosts });
if (config.appEnv === 'production' && config.allowPrivateTargets) throw new Error('private targets are forbidden in production'); // defense in depth: config refuses it too

const pool = createPool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  connectTimeoutMs: config.dbConnectTimeoutMs,
  applicationName: 'worker_monitor',
  onError: (err) => { logger.error({ err }, 'idle db client error'); },
});

const fetcher = createSafeFetch({
  allowedPorts: config.allowedPorts, allowPrivate: config.allowPrivateTargets, resolver: createDnsResolver(config.dnsTimeoutMs, config.dnsServers),
  dnsTimeoutMs: config.dnsTimeoutMs, connectTimeoutMs: config.connectTimeoutMs, tlsTimeoutMs: config.tlsTimeoutMs,
  firstByteTimeoutMs: config.firstByteTimeoutMs, maxRedirects: config.maxRedirects, maxAddresses: config.maxAddresses,
  bodyCapBytes: config.bodyCapBytes, blockedDelayMs: config.blockedDelayMs,
  userAgent: `${PRODUCT.slug}-monitor/${UA_VERSION}${config.abuseUrl === null ? '' : ` (+${config.abuseUrl})`}`,
});

const scheduler = createScheduler({
  pool, clock: systemClock, logger, fetcher, workerId: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
  pollIntervalMs: config.pollIntervalMs, leaseMs: config.leaseMs, claimBatch: config.claimBatch, concurrency: config.concurrency,
  perHostConcurrency: config.perHostConcurrency, hostWaitMs: config.hostWaitMs, maxClaims: config.maxClaims, shutdownTimeoutMs: config.shutdownTimeoutMs,
});

const stopHeartbeat = every(
  config.heartbeatIntervalMs,
  async () => { await beat(pool, 'monitor', await monitorStats(pool, systemClock.now()), systemClock.now()); },
  (err) => { logger.error({ err }, 'heartbeat failed'); },
);
scheduler.start();
logger.info('monitor started');

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  stopHeartbeat();
  const force = setTimeout(() => {
    logger.error('shutdown timeout, forcing exit');
    process.exit(1);
  }, config.shutdownTimeoutMs + 5000);
  force.unref();
  scheduler.stop().then(() => pool.end()).then(
    () => { process.exit(0); },
    (err: unknown) => {
      logger.error({ err }, 'shutdown failed');
      process.exit(1);
    },
  );
}
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });
