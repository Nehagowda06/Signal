import { assertSafeDb, createPool } from '@signal/db';
import { createLogger } from '@signal/shared';
import { loadWorkerConfig } from './config';
import { runCoreTick } from './tick';
import { tickHandler } from './tick-http';

// Serverless entry of the core worker (docs/hosting-vercel.md): one tick per call. Built once per warm instance;
// a bad config fails here, loudly, at first use.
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

export default tickHandler({ secret: config.tickSecret, logger, run: () => runCoreTick({ config, pool, logger }) });
