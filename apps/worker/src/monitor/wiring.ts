import type { Pool } from '@signal/db';
import { PRODUCT, type Clock, type Logger, type MonitorWorkerConfig } from '@signal/shared';
import { createDnsResolver, createSafeFetch } from './safe-fetch';
import { createScheduler, type Scheduler } from './scheduler';

const UA_VERSION = '1';

/**
 * The monitor's fetcher + scheduler, built from config. One place, used by the long-running process (monitor-main.ts)
 * and by the one-shot tick (monitor-tick.ts), so the two can never drift. safeFetch stays the only egress (I9).
 */
export function createMonitorScheduler(o: {
  config: MonitorWorkerConfig;
  pool: Pool;
  logger: Logger;
  clock: Clock;
  workerId: string;
}): Scheduler {
  const { config } = o;
  const fetcher = createSafeFetch({
    allowedPorts: config.allowedPorts, allowPrivate: config.allowPrivateTargets, resolver: createDnsResolver(config.dnsTimeoutMs, config.dnsServers),
    dnsTimeoutMs: config.dnsTimeoutMs, connectTimeoutMs: config.connectTimeoutMs, tlsTimeoutMs: config.tlsTimeoutMs,
    firstByteTimeoutMs: config.firstByteTimeoutMs, maxRedirects: config.maxRedirects, maxAddresses: config.maxAddresses,
    bodyCapBytes: config.bodyCapBytes, blockedDelayMs: config.blockedDelayMs,
    userAgent: `${PRODUCT.slug}-monitor/${UA_VERSION}${config.abuseUrl === null ? '' : ` (+${config.abuseUrl})`}`,
  });
  return createScheduler({
    pool: o.pool, clock: o.clock, logger: o.logger, fetcher, workerId: o.workerId,
    pollIntervalMs: config.pollIntervalMs, leaseMs: config.leaseMs, claimBatch: config.claimBatch, concurrency: config.concurrency,
    perHostConcurrency: config.perHostConcurrency, hostWaitMs: config.hostWaitMs, maxClaims: config.maxClaims, shutdownTimeoutMs: config.shutdownTimeoutMs,
  });
}
