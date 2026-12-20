import { payloadId, processConfigJob, processMonitorJob, processRouteJob, refreshReadiness, withWorkerTx, type ClaimedJob, type Pool } from '@signal/db';
import type { AlertSettings, Clock, Logger } from '@signal/shared';
import { planAlertJob } from './alerts/plan';
import type { DetectContext } from './detectors';
import { processDelivery } from './process';
import type { JobHandler } from './runner';

/** `detect` queue: payload {environment_id, delivery_id} (validated: job payload is untrusted input). */
export function detectHandler(pool: Pool, ctx: () => DetectContext, readinessDelayMs?: number): JobHandler {
  return async (job: ClaimedJob) => {
    const environmentId = payloadId(job.payload, 'environment_id');
    const deliveryId = payloadId(job.payload, 'delivery_id');
    await processDelivery(pool, {
      projectId: job.projectId, environmentId, deliveryId, ctx: ctx(), ...(readinessDelayMs === undefined ? {} : { readinessDelayMs }),
    });
  };
}

/** `readiness` queue: payload {environment_id}. Recomputes the checks from current data. */
export function readinessHandler(pool: Pool, o: { clock: Clock; windowMs: number }): JobHandler {
  return async (job: ClaimedJob) => {
    const environmentId = payloadId(job.payload, 'environment_id');
    await withWorkerTx(pool, job.projectId, (tx) => refreshReadiness(tx, { projectId: job.projectId, environmentId, now: o.clock.now(), windowMs: o.windowMs }));
  };
}

/** `config` queue: payload {environment_id}. Makes the missing-variable incidents match the latest reports (open on missing, resolve on set). */
export function configHandler(pool: Pool, o: { clock: Clock; logger: Logger }): JobHandler {
  return async (job: ClaimedJob) => {
    const environmentId = payloadId(job.payload, 'environment_id');
    const r = await processConfigJob(pool, { projectId: job.projectId, environmentId, now: o.clock.now() });
    o.logger.info({ jobId: job.id, result: r }, 'config reports synced');
  };
}

/** `route` queue: payload {environment_id}. Opens and closes route incidents from the current counts. */
export function routeHandler(pool: Pool, o: { clock: Clock; logger: Logger }): JobHandler {
  return async (job: ClaimedJob) => {
    const environmentId = payloadId(job.payload, 'environment_id');
    const r = await processRouteJob(pool, { projectId: job.projectId, environmentId, now: o.clock.now() });
    o.logger.info({ jobId: job.id, result: r }, 'routes evaluated');
  };
}

/** `alert` queue: plan mails for an incident transition / verification / test (outbox rows + `mail` jobs). */
export function alertHandler(pool: Pool, o: { clock: Clock; settings: AlertSettings; logger: Logger }): JobHandler {
  return async (job: ClaimedJob) => {
    const r = await planAlertJob(pool, job, { now: o.clock.now(), settings: o.settings });
    o.logger.info({ jobId: job.id, result: r }, 'alert planned');
  };
}

/** `monitor` queue: a monitor changed state → make its incident match (open on down, resolve on up). Payload is untrusted input. */
export function monitorHandler(pool: Pool, o: { clock: Clock; logger: Logger }): JobHandler {
  return async (job: ClaimedJob) => {
    const monitorId = payloadId(job.payload, 'monitor_id');
    const r = await processMonitorJob(pool, { projectId: job.projectId, monitorId, now: o.clock.now() });
    o.logger.info({ jobId: job.id, result: r }, 'monitor transition handled');
  };
}
