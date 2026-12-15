import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { assertSafeDb, beat, createPool, monitorStats } from '@signal/db';
import { createLogger, systemClock } from '@signal/shared';
import { loadMonitorWorkerConfig } from './config';
import { every } from './maintenance';
import { createMonitorScheduler } from './monitor/wiring';

// Monitor process (P1.7): scheduler + runner for API health checks. SEPARATE from the core worker: it is the only
// process that fetches customer URLs, with its own least-privilege DB role (worker_monitor). Deploy: egress-filtered
// network (private + metadata ranges denied), no cloud role, non-root, no secrets besides its own DB role URL.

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

const scheduler = createMonitorScheduler({
  config, pool, logger, clock: systemClock, workerId: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`,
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
