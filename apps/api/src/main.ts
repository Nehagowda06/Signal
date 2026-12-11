import { assertSafeDb, createPool } from '@signal/db';
import { createLogger, systemClock } from '@signal/shared';
import { createRemoteJWKSet } from 'jose';
import { buildApp } from './app';
import { createTokenVerifier } from './auth/verifier';
import { loadConfig } from './config';

const config = loadConfig();
const logger = createLogger({ level: config.logLevel, name: 'api' });

// Non-production boot must not touch a non-allowlisted (e.g. prod) database.
if (config.appEnv !== 'production') {
  assertSafeDb(config.databaseUrl, { appEnv: config.appEnv, allowedHosts: config.dbAllowedHosts });
}

const pool = createPool({
  connectionString: config.databaseUrl,
  max: config.dbPoolMax,
  connectTimeoutMs: config.dbConnectTimeoutMs,
  applicationName: 'api',
  onError: (err) => { logger.error({ err }, 'idle db client error'); },
});
const verifyToken = createTokenVerifier({
  issuer: config.authIssuer,
  audience: config.authAudience,
  clockSkewSeconds: config.authClockSkewSeconds,
  clock: systemClock,
  keys: createRemoteJWKSet(new URL(config.authJwksUrl), {
    timeoutDuration: config.authJwksTimeoutMs,
    cacheMaxAge: config.authJwksCacheMaxAgeMs,
    cooldownDuration: config.authJwksCooldownMs,
  }),
});
const app = buildApp({ config, pool, logger, verifyToken });
app.addHook('onClose', async () => {
  await pool.end();
});

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'shutting down');
  const timer = setTimeout(() => {
    logger.error('shutdown timeout, forcing exit');
    process.exit(1);
  }, config.shutdownTimeoutMs);
  timer.unref();
  app.close().then(
    () => { process.exit(0); },
    (err: unknown) => {
      logger.error({ err }, 'shutdown failed');
      process.exit(1);
    },
  );
}
process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });

await app.listen({ host: config.host, port: config.port });
