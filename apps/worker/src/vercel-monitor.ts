import { assertSafeDb, createPool } from '@signal/db';
import { createLogger } from '@signal/shared';
import { loadMonitorWorkerConfig } from './config';
import { runMonitorTick } from './tick';
import { tickHandler } from './tick-http';

// Serverless entry of the monitor (docs/hosting-vercel.md): one tick per call, as its own deployment with its own
// least-privilege database role (worker_monitor): the only deployment that fetches customer URLs, only through safeFetch.
const config = loadMonitorWorkerConfig();
const logger = createLogger({ level: config.logLevel, name: 'monitor' });
if (config.appEnv !== 'production') assertSafeDb(config.databaseUrl, { appEnv: config.appEnv, allowedHosts: config.dbAllowedHosts });
if (config.appEnv === 'production' && config.allowPrivateTargets) throw new Error('private targets are forbidden in production');

const pool = createPool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  connectTimeoutMs: config.dbConnectTimeoutMs,
  applicationName: 'worker_monitor',
  onError: (err) => { logger.error({ err }, 'idle db client error'); },
});

export default tickHandler({ secret: config.tickSecret, logger, run: () => runMonitorTick({ config, pool, logger }) });
