import type { Pool } from '@signal/db';
import { systemClock, type Logger, type WorkerConfig } from '@signal/shared';
import { CircuitBreaker } from './alerts/breaker';
import { mailHandler } from './alerts/send';
import { createEmailSender } from './alerts/sender';
import type { DetectContext } from './detectors';
import { alertHandler, configHandler, detectHandler, monitorHandler, readinessHandler, routeHandler } from './handlers';
import type { QueueSpec } from './runner';

/**
 * Which queues the core worker consumes and how. One place, used by the long-running process (main.ts) and by the
 * one-shot tick (tick.ts), so the two can never drift.
 */
export function createCoreWiring(o: { config: WorkerConfig; pool: Pool; logger: Logger }): {
  queues: Record<string, QueueSpec>;
  detectCtx: () => DetectContext;
} {
  const { config, pool, logger } = o;
  const detectCtx = (): DetectContext => ({ now: systemClock.now(), ...config.detect });

  const queues: Record<string, QueueSpec> = {
    detect: { handler: detectHandler(pool, detectCtx, config.readiness.debounceMs), concurrency: config.detectConcurrency },
    readiness: { handler: readinessHandler(pool, { clock: systemClock, windowMs: config.readiness.windowMs }), concurrency: 1 },
    config: { handler: configHandler(pool, { clock: systemClock, logger }), concurrency: 1 },
    route: { handler: routeHandler(pool, { clock: systemClock, logger }), concurrency: 1 },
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
  return { queues, detectCtx };
}
