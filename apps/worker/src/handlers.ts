import { payloadId, processMonitorJob, type ClaimedJob, type Pool } from '@signal/db';
import type { AlertSettings, Clock, Logger } from '@signal/shared';
import { planAlertJob } from './alerts/plan';
import type { DetectContext } from './detectors';
import { processDelivery } from './process';
import type { JobHandler } from './runner';

/** `detect` queue: payload {environment_id, delivery_id} (validated: job payload is untrusted input). */
export function detectHandler(pool: Pool, ctx: () => DetectContext): JobHandler {
  return async (job: ClaimedJob) => {
    const environmentId = payloadId(job.payload, 'environment_id');
    const deliveryId = payloadId(job.payload, 'delivery_id');
    await processDelivery(pool, { projectId: job.projectId, environmentId, deliveryId, ctx: ctx() });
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
