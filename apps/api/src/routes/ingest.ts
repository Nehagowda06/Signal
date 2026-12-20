import { applyBatch, authenticateApiKey, recordPing, recordQuotaHit, withIngestTx, type KeyIdentity, type Pool } from '@signal/db';
import { AppError, PermanentError, TransientError, countStripped, ingestEnvelope, ingestRecord, type Clock, type Config, type IngestRecord } from '@signal/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IngestMetrics } from '../metrics';
import { RateLimiter } from '../rate-limit';

export interface IngestDeps {
  config: Config;
  pool: Pool;
  clock: Clock;
  metrics: IngestMetrics;
}

const MAX_AUTH_HEADER = 512; // keys are ~55 chars; anything longer is not ours
const BEARER_RE = /^Bearer (sig_[A-Za-z0-9_-]+)$/;
const identities = new WeakMap<FastifyRequest, KeyIdentity>();

/** Handler accessor: identity comes ONLY from the authenticated key row, never from the payload (I2). */
function identityOf(req: FastifyRequest): KeyIdentity {
  const i = identities.get(req);
  if (!i) throw new PermanentError('unauthenticated');
  return i;
}

const secondsToUtcMidnight = (now: Date): number =>
  Math.max(1, Math.ceil((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000));

type RecordResult = { index: number; status: 'accepted' } | { index: number; status: 'rejected'; code: 'invalid_record' };

/**
 * Ingest scope: API key ONLY. One identical 401 for malformed/unknown/revoked/JWT (no oracle).
 * Order: IP limit → load shed → authenticate → key limit. Hot path after that: validate → write → enqueue → 202 (I7).
 */
export function ingestRoutes(scope: FastifyInstance, deps: IngestDeps): void {
  const { config, pool, clock, metrics } = deps;
  const minute = 60_000;
  const byIp = new RateLimiter(config.rateLimitIngestIpPerMinute, minute, config.rateLimitMaxKeys, clock);
  const byKey = new RateLimiter(config.rateLimitIngestKeyPerMinute, minute, config.rateLimitMaxKeys, clock);

  // Rejections by stable code (parser errors have no code of ours → invalid_request).
  scope.addHook('onError', (_req, _reply, error, done) => {
    metrics.rejected(error instanceof AppError ? error.code : 'invalid_request');
    done();
  });

  scope.addHook('onRequest', async (req) => {
    const ip = byIp.hit(req.ip);
    if (!ip.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: ip.retryAfterSeconds });

    // Load shed before the DB saturates (pool queue is the saturation signal).
    if (pool.waitingCount > config.ingestMaxDbWaiting) {
      throw new TransientError('overloaded', { retryAfterSeconds: config.ingestRetryAfterSeconds });
    }

    const header = req.headers.authorization;
    const raw = typeof header === 'string' && header.length <= MAX_AUTH_HEADER ? BEARER_RE.exec(header)?.[1] : undefined;
    const identity = raw === undefined ? null : await authenticateApiKey(pool, raw);
    if (!identity) throw new PermanentError('unauthenticated');

    const k = byKey.hit(identity.keyId);
    if (!k.allowed) throw new PermanentError('rate_limited', { retryAfterSeconds: k.retryAfterSeconds });
    identities.set(req, identity);
  });

  // Key check without writing: SDK/setup UI can prove a key works and which environment it feeds.
  // Setup wizard step 1: "the SDK reached us with a working key". Retry-safe: one row per environment, upserted.
  scope.post('/v1/ping', { config: { authz: 'ingest' } }, async (req) => {
    const identity = identityOf(req);
    await recordPing(pool, identity, clock.now());
    return { ok: true, environment: identity.env };
  });

  scope.post('/v1/ingest', { config: { authz: 'ingest' } }, async (req, reply) => {
    const identity = identityOf(req);
    const envelope = ingestEnvelope.safeParse(req.body);
    if (!envelope.success) throw new PermanentError('invalid_request');

    // Per-record validation: one bad record does not sink the batch. Unknown fields stripped + counted (I3, I14).
    const results: RecordResult[] = [];
    const valid: IngestRecord[] = [];
    let stripped = 0;
    for (const [index, raw] of envelope.data.records.entries()) {
      const parsed = ingestRecord.safeParse(raw);
      if (!parsed.success) {
        results.push({ index, status: 'rejected', code: 'invalid_record' });
        continue;
      }
      stripped += countStripped(raw, parsed.data);
      valid.push(parsed.data);
      results.push({ index, status: 'accepted' });
    }
    const rejected = results.length - valid.length;
    if (valid.length === 0) {
      // Whole request unusable: 422 + per-index reasons. Counted so it is visible, not silent.
      metrics.rejected('invalid_record', rejected);
      return reply.status(422).send({ error: { code: 'invalid_records', message: 'No valid records', request_id: req.id }, results });
    }

    const now = clock.now();
    let configOverflow: number;
    let requestOverflow: number;
    try {
      // 202 only AFTER commit (I7): any throw below → no 2xx, nothing persisted.
      const applied = await withIngestTx(pool, identity, (tx) =>
        applyBatch(tx, valid, {
          now,
          maxEventTypesPerProject: config.maxEventTypesPerProject,
          deliveriesPerDay: config.ingestDeliveriesPerDay,
          strippedFields: stripped,
          rejectedRecords: rejected,
        }),
      );
      configOverflow = applied.configOverflow;
      requestOverflow = applied.requestOverflow;
    } catch (err) {
      if ((err as { code?: unknown }).code === 'quota_exceeded') {
        try {
          await recordQuotaHit(pool, identity, now);
        } catch (hitErr) {
          req.log.error({ err: hitErr }, 'quota hit not recorded'); // must not mask the 429
        }
        throw new PermanentError('quota_exceeded', { retryAfterSeconds: secondsToUtcMidnight(now) });
      }
      if (err instanceof TransientError) throw new TransientError(err.code, { cause: err, retryAfterSeconds: config.ingestRetryAfterSeconds });
      throw err;
    }
    if (configOverflow > 0) metrics.rejected('config_name_overflow', configOverflow); // I14: over the per-environment cap, visible not silent
    if (requestOverflow > 0) metrics.rejected('request_quota', requestOverflow); // I14: route telemetry over the daily cap
    metrics.accepted(valid.length);
    metrics.rejected('invalid_record', rejected);
    return reply.status(202).send({ accepted: valid.length, rejected, results });
  });
}
