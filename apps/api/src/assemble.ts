import { assertSafeDb, createPool, type Pool } from '@signal/db';
import { createLogger, systemClock, type Config, type Logger } from '@signal/shared';
import { createRemoteJWKSet } from 'jose';
import { buildApp, type App } from './app';
import { createTokenVerifier } from './auth/verifier';
import { loadConfig } from './config';

/** Config → logger → database pool → token verifier → app. Shared by the long-running server (main.ts) and the serverless entry (vercel.ts). */
export function assembleApi(host: { platformProxy?: boolean } = {}): { app: App; config: Config; logger: Logger; pool: Pool } {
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
  const app = buildApp({ config, pool, logger, verifyToken, platformProxy: host.platformProxy === true });
  app.addHook('onClose', async () => {
    await pool.end();
  });
  return { app, config, logger, pool };
}
