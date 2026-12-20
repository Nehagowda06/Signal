import { PermanentError, scrubText, CONFIG_LIMITS, INGEST_LIMITS, type CallRecord, type ConfigRecord, type FinishRecord, type IngestRecord, type SdkHealthRecord, type StartRecord, type VerifiedRecord, type RejectRecord, type RequestRecord, type ExpectRecord } from '@signal/shared';
import type { Pool } from './pool';
import { canonHash } from './canon';
import { applyExpectations, applyRequests } from './requests';
import { clientOf, withIngestTx, type IngestTx } from './tx';

export { withIngestTx, type IngestTx };

export interface ApplyContext {
  /** Server receive time (I13): the only clock detection may use. */
  now: Date;
  maxEventTypesPerProject: number;
  deliveriesPerDay: number;
  /** Daily cap on route telemetry (default ROUTE_LIMITS.requestsPerDay). */
  requestsPerDay?: number;
  /** Visibility counters (I14): fields stripped / records rejected by the API before they got here. */
  strippedFields: number;
  rejectedRecords: number;
}

export interface ApplyResult {
  newDeliveries: number;
  eventTypeOverflow: number;
  /** Environment-variable names and addresses of config reports that did not fit under the per-environment cap (I14: counted, not silent). */
  configOverflow: number;
  /** Route records dropped by the daily cap (I14). */
  requestOverflow: number;
}

const OTHER_EVENT_TYPE = '__other';
const DAY_MS = 86_400_000;
const FUTURE_SKEW_MS = 5 * 60_000;

type DeliveryRecord = Exclude<IngestRecord, SdkHealthRecord | ConfigRecord | RequestRecord | ExpectRecord>;
const isDelivery = (r: IngestRecord): r is DeliveryRecord => r.kind !== 'sdk_health' && r.kind !== 'config' && r.kind !== 'request' && r.kind !== 'expect';

interface Patch {
  provider: string;
  event_id: string | null;
  event_type: string | null;
  livemode: boolean | null;
  object_type: string | null;
  object_id: string | null;
  provider_created_at: Date | null;
  api_version: string | null;
  signature: string | null;
  reject_reason: string | null;
  outcome: string | null;
  http_status: number | null;
  duration_ms: number | null;
  error_code: string | null;
  error_class: string | null;
  error_message: string | null;
  steps: string | null;
  finish_canon: string | null;
  started_at: Date | null;
  clock_suspect: boolean;
  sdk_version: string | null;
  sdk_runtime: string | null;
  sdk_instance: string | null;
  release: string | null;
  deploy_env: string | null;
  synthetic: boolean | null;
}

const EMPTY: Omit<Patch, 'provider'> = {
  event_id: null, event_type: null, livemode: null, object_type: null, object_id: null, signature: null, reject_reason: null, provider_created_at: null, api_version: null,
  outcome: null, http_status: null, duration_ms: null, error_code: null, error_class: null, error_message: null, steps: null,
  finish_canon: null, started_at: null, clock_suspect: false, sdk_version: null, sdk_runtime: null, sdk_instance: null,
  release: null, deploy_env: null, synthetic: null,
};

function startPatch(r: StartRecord, now: Date): Patch {
  let startedAt: Date | null = null;
  let suspect = false;
  if (r.started_at !== undefined) {
    const t = new Date(r.started_at);
    // Client clock is untrusted (I13): out of [-24h, +5m] → dropped + flagged, never used for ordering.
    if (t.getTime() >= now.getTime() - DAY_MS && t.getTime() <= now.getTime() + FUTURE_SKEW_MS) startedAt = t;
    else suspect = true;
  }
  return {
    ...EMPTY, provider: r.provider, started_at: startedAt, clock_suspect: suspect,
    sdk_version: r.sdk?.version ?? null, sdk_runtime: r.sdk?.runtime ?? null, sdk_instance: r.sdk?.instance ?? null,
    release: r.release ?? null, deploy_env: r.deploy_env ?? null, synthetic: r.synthetic ?? null,
  };
}

const verifiedPatch = (r: VerifiedRecord, eventType: string): Patch => ({
  ...EMPTY, provider: r.provider, signature: 'valid', event_id: r.event_id, event_type: eventType,
  livemode: r.livemode ?? null, object_type: r.object_type ?? null, object_id: r.object_id ?? null,
  provider_created_at: r.provider_created === undefined ? null : new Date(r.provider_created * 1000), api_version: r.api_version ?? null,
});

const rejectPatch = (r: RejectRecord): Patch => ({ ...EMPTY, provider: r.provider, signature: 'invalid', reject_reason: r.reason });

function finishPatch(r: FinishRecord): Patch {
  // Server-authoritative scrub (I3): same code as the SDK; message cut to 500.
  const message = r.error?.message === undefined ? null : scrubText(r.error.message, INGEST_LIMITS.maxErrorMessage);
  const payload = {
    outcome: r.outcome, http: r.http_status_returned ?? null, ms: r.duration_ms ?? null,
    code: r.error?.code ?? null, cls: r.error?.class ?? null, msg: message, steps: r.steps ?? null,
  };
  return {
    ...EMPTY, provider: r.provider, outcome: r.outcome, signature: r.signature ?? null,
    http_status: r.http_status_returned ?? null, duration_ms: r.duration_ms ?? null,
    error_code: r.error?.code ?? null, error_class: r.error?.class ?? null, error_message: message,
    steps: r.steps === undefined ? null : JSON.stringify(r.steps), finish_canon: canonHash(payload),
  };
}

// Finish group wins as a unit: higher outcome rank, tie → smaller canonical hash. Commutative + idempotent (I6).
const FINISH_WINS = `(EXCLUDED.outcome IS NOT NULL AND (deliveries.outcome IS NULL
  OR outcome_rank(EXCLUDED.outcome) > outcome_rank(deliveries.outcome)
  OR (EXCLUDED.outcome = deliveries.outcome AND EXCLUDED.finish_canon < deliveries.finish_canon)))`;
const fin = (col: string): string => `${col} = CASE WHEN ${FINISH_WINS} THEN EXCLUDED.${col} ELSE deliveries.${col} END`;
const differs = (col: string): string => `(deliveries.${col} IS NOT NULL AND EXCLUDED.${col} IS NOT NULL AND deliveries.${col} <> EXCLUDED.${col})`;
const MERGED_LIVEMODE = 'bool_min(deliveries.livemode, EXCLUDED.livemode)';

// I4: one atomic upsert on UNIQUE (environment_id, delivery_id). Absent field never overwrites; identity fields:
// smallest wins + conflict flag; signature/outcome by rank. xmax = 0 ⇒ row was inserted by THIS statement.
const UPSERT_DELIVERY = `
INSERT INTO deliveries (project_id, environment_id, delivery_id, provider, event_id, event_type, livemode, object_type, object_id,
  signature, reject_reason, outcome, http_status_returned, duration_ms, error_code, error_class, error_message, steps, finish_canon,
  started_at, clock_suspect, sdk_version, sdk_runtime, sdk_instance, release, deploy_env, synthetic, env_mismatch,
  first_received_at, last_received_at, provider_created_at, api_version)
VALUES ($1, $2, $3, $4, $5, $6, $7::boolean, $8, $9, COALESCE($10, 'not_checked'), $11, $12, $13::smallint, $14::integer, $15, $16, $17,
  $18::jsonb, $19, $20::timestamptz, $21::boolean, $22, $23, $24::uuid, $25, $26, COALESCE($27::boolean, false),
  ($7::boolean IS NOT NULL AND $7::boolean <> ($29 = 'live')), $28::timestamptz, $28::timestamptz, $30::timestamptz, $31)
ON CONFLICT (environment_id, delivery_id) DO UPDATE SET
  provider = LEAST(deliveries.provider, EXCLUDED.provider),
  event_id = LEAST(deliveries.event_id, EXCLUDED.event_id),
  event_type = LEAST(deliveries.event_type, EXCLUDED.event_type),
  livemode = ${MERGED_LIVEMODE},
  object_type = LEAST(deliveries.object_type, EXCLUDED.object_type),
  object_id = LEAST(deliveries.object_id, EXCLUDED.object_id),
  provider_created_at = LEAST(deliveries.provider_created_at, EXCLUDED.provider_created_at),
  api_version = LEAST(deliveries.api_version, EXCLUDED.api_version),
  signature = CASE WHEN signature_rank(EXCLUDED.signature) > signature_rank(deliveries.signature) THEN EXCLUDED.signature ELSE deliveries.signature END,
  reject_reason = LEAST(deliveries.reject_reason, EXCLUDED.reject_reason),
  ${fin('outcome')}, ${fin('http_status_returned')}, ${fin('duration_ms')}, ${fin('error_code')}, ${fin('error_class')},
  ${fin('error_message')}, ${fin('steps')}, ${fin('finish_canon')},
  started_at = LEAST(deliveries.started_at, EXCLUDED.started_at),
  clock_suspect = deliveries.clock_suspect OR EXCLUDED.clock_suspect,
  sdk_version = LEAST(deliveries.sdk_version, EXCLUDED.sdk_version),
  sdk_runtime = LEAST(deliveries.sdk_runtime, EXCLUDED.sdk_runtime),
  sdk_instance = LEAST(deliveries.sdk_instance, EXCLUDED.sdk_instance),
  release = LEAST(deliveries.release, EXCLUDED.release),
  deploy_env = LEAST(deliveries.deploy_env, EXCLUDED.deploy_env),
  synthetic = deliveries.synthetic OR EXCLUDED.synthetic,
  conflict = deliveries.conflict OR ${['provider', 'event_id', 'event_type', 'livemode', 'object_type', 'object_id', 'provider_created_at', 'api_version', 'outcome'].map(differs).join(' OR ')},
  env_mismatch = (${MERGED_LIVEMODE} IS NOT NULL AND ${MERGED_LIVEMODE} <> ($29 = 'live')),
  first_received_at = LEAST(deliveries.first_received_at, EXCLUDED.first_received_at),
  last_received_at = GREATEST(deliveries.last_received_at, EXCLUDED.last_received_at)
RETURNING (xmax = 0) AS inserted, provider, event_id`;

interface UpsertRow {
  inserted: boolean;
  provider: string;
  event_id: string | null;
}

const UPSERT_CALL = `
INSERT INTO delivery_calls (project_id, environment_id, delivery_id, seq, method, host, status, ms, timeout_set, outcome, content_class, size, label, canon)
VALUES ($1, $2, $3, $4, $5, $6, $7::smallint, $8, $9, $10, $11, $12::integer, $13, $14)
ON CONFLICT (environment_id, delivery_id, seq) DO UPDATE SET
  method = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.method ELSE delivery_calls.method END,
  host = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.host ELSE delivery_calls.host END,
  status = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.status ELSE delivery_calls.status END,
  ms = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.ms ELSE delivery_calls.ms END,
  timeout_set = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.timeout_set ELSE delivery_calls.timeout_set END,
  outcome = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.outcome ELSE delivery_calls.outcome END,
  content_class = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.content_class ELSE delivery_calls.content_class END,
  size = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.size ELSE delivery_calls.size END,
  label = CASE WHEN EXCLUDED.canon < delivery_calls.canon THEN EXCLUDED.label ELSE delivery_calls.label END,
  conflict = delivery_calls.conflict OR EXCLUDED.canon <> delivery_calls.canon,
  canon = LEAST(delivery_calls.canon, EXCLUDED.canon)`;

const UPSERT_HEALTH = `
INSERT INTO sdk_health (project_id, environment_id, sdk_instance, dropped, retried, last_error_code, updated_at)
VALUES ($1, $2, $3, $4, $5, $6, $7)
ON CONFLICT (environment_id, sdk_instance) DO UPDATE SET
  dropped = GREATEST(sdk_health.dropped, EXCLUDED.dropped),
  retried = GREATEST(sdk_health.retried, EXCLUDED.retried),
  last_error_code = LEAST(sdk_health.last_error_code, EXCLUDED.last_error_code),
  updated_at = GREATEST(sdk_health.updated_at, EXCLUDED.updated_at)`;

// Latest report wins by SERVER receive time (I13); `missing_since` marks the start of the current missing stretch (keys the incident link).
const UPSERT_CONFIG = `
INSERT INTO config_reports (project_id, environment_id, name, present, reported_at, missing_since, sdk_instance)
SELECT $1, $2, t.name, t.present, $3::timestamptz, CASE WHEN t.present THEN NULL ELSE $3::timestamptz END, t.instance
FROM unnest($4::text[], $5::boolean[], $6::uuid[]) AS t(name, present, instance)
ON CONFLICT (environment_id, name) DO UPDATE SET
  present = EXCLUDED.present, reported_at = EXCLUDED.reported_at, sdk_instance = EXCLUDED.sdk_instance,
  missing_since = CASE WHEN EXCLUDED.present THEN NULL WHEN config_reports.present THEN EXCLUDED.reported_at ELSE config_reports.missing_since END
WHERE config_reports.reported_at <= EXCLUDED.reported_at`;

// P3.4: the same rule per deployment kind, so a preview copy and production never overwrite each other.
const UPSERT_CONFIG_DEPLOY = `
INSERT INTO config_deploy_reports (project_id, environment_id, deploy_env, name, present, reported_at, missing_since, sdk_instance)
SELECT $1, $2, t.deploy_env, t.name, t.present, $3::timestamptz, CASE WHEN t.present THEN NULL ELSE $3::timestamptz END, t.instance
FROM unnest($4::text[], $5::text[], $6::boolean[], $7::uuid[]) AS t(deploy_env, name, present, instance)
ON CONFLICT (environment_id, deploy_env, name) DO UPDATE SET
  present = EXCLUDED.present, reported_at = EXCLUDED.reported_at, sdk_instance = EXCLUDED.sdk_instance,
  missing_since = CASE WHEN EXCLUDED.present THEN NULL WHEN config_deploy_reports.present THEN EXCLUDED.reported_at ELSE config_deploy_reports.missing_since END
WHERE config_deploy_reports.reported_at <= EXCLUDED.reported_at`;

const UPSERT_CONFIG_URL = `
INSERT INTO config_url_reports (project_id, environment_id, deploy_env, label, host, scheme, reported_at, changed_at, sdk_instance)
SELECT $1, $2, t.deploy_env, t.label, t.host, t.scheme, $3::timestamptz, $3::timestamptz, t.instance
FROM unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::uuid[]) AS t(deploy_env, label, host, scheme, instance)
ON CONFLICT (environment_id, deploy_env, label) DO UPDATE SET
  host = EXCLUDED.host, scheme = EXCLUDED.scheme, reported_at = EXCLUDED.reported_at, sdk_instance = EXCLUDED.sdk_instance,
  changed_at = CASE WHEN config_url_reports.host = EXCLUDED.host AND config_url_reports.scheme = EXCLUDED.scheme THEN config_url_reports.changed_at ELSE EXCLUDED.reported_at END
WHERE config_url_reports.reported_at <= EXCLUDED.reported_at`;

// Event row is DERIVED from valid deliveries (I5/I6): recomputed under a per-event lock, so it depends only on the
// final delivery set, never on arrival order. No valid delivery left → row removed.
const REFRESH_EVENT = `
INSERT INTO events (project_id, environment_id, provider, event_id, event_type, livemode, object_type, object_id, created_at,
  provider_created_at, api_version)
SELECT $1, $2, $3, $4, min(event_type), bool_and(livemode), min(object_type), min(object_id), $5::timestamptz,
  min(provider_created_at), min(api_version)
FROM deliveries WHERE environment_id = $2 AND provider = $3 AND event_id = $4 AND signature = 'valid'
HAVING count(*) > 0
ON CONFLICT (environment_id, provider, event_id, trust) DO UPDATE SET
  event_type = EXCLUDED.event_type, livemode = EXCLUDED.livemode, object_type = EXCLUDED.object_type, object_id = EXCLUDED.object_id,
  provider_created_at = EXCLUDED.provider_created_at, api_version = EXCLUDED.api_version`;

/**
 * Apply one validated batch in the caller's tx (I7: data + detect job commit together; 202 only after commit).
 * Retry/duplicate/crash safe: every statement is an idempotent merge; counters move only on first insert (I4).
 * Lock order is fixed (event-types lock → deliveries by id → events by key → calls → health → usage) so concurrent
 * batches cannot deadlock on each other; 40P01 is retried by the tx wrapper anyway.
 */
export async function applyBatch(tx: IngestTx, records: readonly IngestRecord[], ctx: ApplyContext): Promise<ApplyResult> {
  const c = clientOf(tx);
  const nowIso = ctx.now.toISOString();
  const deliveryRecords = records.filter(isDelivery);

  // 0. event-type cardinality cap (I14). Documented order-dependence: WHICH types fit under the cap depends on arrival.
  const wanted = new Map<string, { provider: string; type: string }>();
  for (const r of deliveryRecords) if (r.kind === 'verified') wanted.set(`${r.provider}\u0000${r.event_type}`, { provider: r.provider, type: r.event_type });
  const resolved = new Map<string, string>();
  if (wanted.size > 0) {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 4))', [`event_types:${tx.projectId}`]);
    const keys = [...wanted.values()].sort((a, b) => (a.provider + a.type < b.provider + b.type ? -1 : 1));
    const known = await c.query<{ provider: string; event_type: string }>(
      'SELECT provider, event_type FROM event_types WHERE project_id = $1 AND (provider, event_type) IN (SELECT * FROM unnest($2::text[], $3::text[]))',
      [tx.projectId, keys.map((k) => k.provider), keys.map((k) => k.type)],
    );
    const knownSet = new Set(known.rows.map((r) => `${r.provider}\u0000${r.event_type}`));
    const total = await c.query<{ n: string }>('SELECT count(*) AS n FROM event_types WHERE project_id = $1', [tx.projectId]);
    let room = ctx.maxEventTypesPerProject - Number(total.rows[0]?.n ?? 0);
    const fresh: { provider: string; type: string }[] = [];
    for (const k of keys) {
      const key = `${k.provider}\u0000${k.type}`;
      if (knownSet.has(key)) resolved.set(key, k.type);
      else if (room > 0) { room--; fresh.push(k); resolved.set(key, k.type); }
      else resolved.set(key, OTHER_EVENT_TYPE);
    }
    if (fresh.length > 0) {
      await c.query('INSERT INTO event_types (project_id, provider, event_type) SELECT $1, * FROM unnest($2::text[], $3::text[]) ON CONFLICT DO NOTHING', [
        tx.projectId, fresh.map((k) => k.provider), fresh.map((k) => k.type),
      ]);
    }
  }
  let eventTypeOverflow = 0;

  // 1. deliveries, sorted by id. Lock existing rows first so old event keys are read consistently.
  const byDelivery = new Map<string, DeliveryRecord[]>();
  for (const r of deliveryRecords) byDelivery.set(r.delivery_id, [...(byDelivery.get(r.delivery_id) ?? []), r]);
  const ids = [...byDelivery.keys()].sort();
  const eventKeys = new Map<string, { provider: string; eventId: string }>();
  const addKey = (provider: string, eventId: string | null): void => {
    if (eventId !== null) eventKeys.set(`${provider}\u0000${eventId}`, { provider, eventId });
  };
  if (ids.length > 0) {
    const old = await c.query<{ provider: string; event_id: string | null }>(
      'SELECT provider, event_id FROM deliveries WHERE environment_id = $1 AND delivery_id = ANY($2::uuid[]) ORDER BY delivery_id FOR UPDATE',
      [tx.environmentId, ids],
    );
    for (const o of old.rows) addKey(o.provider, o.event_id);
  }
  let newDeliveries = 0;
  for (const id of ids) {
    for (const r of byDelivery.get(id) ?? []) {
      let p: Patch;
      switch (r.kind) {
        case 'start': p = startPatch(r, ctx.now); break;
        case 'verified': {
          const type = resolved.get(`${r.provider}\u0000${r.event_type}`) ?? OTHER_EVENT_TYPE;
          if (type === OTHER_EVENT_TYPE) eventTypeOverflow++;
          p = verifiedPatch(r, type);
          break;
        }
        case 'reject': p = rejectPatch(r); break;
        case 'finish': p = finishPatch(r); break;
        case 'call': p = { ...EMPTY, provider: r.provider }; break;
      }
      const res = await c.query<UpsertRow>(UPSERT_DELIVERY, [
        tx.projectId, tx.environmentId, id, p.provider, p.event_id, p.event_type, p.livemode, p.object_type, p.object_id,
        p.signature, p.reject_reason, p.outcome, p.http_status, p.duration_ms, p.error_code, p.error_class, p.error_message,
        p.steps, p.finish_canon, p.started_at, p.clock_suspect, p.sdk_version, p.sdk_runtime, p.sdk_instance, p.release,
        p.deploy_env, p.synthetic, nowIso, tx.env, p.provider_created_at, p.api_version,
      ]);
      const row = res.rows[0];
      if (!row) throw new Error('delivery upsert returned no row');
      if (row.inserted) newDeliveries++;
      addKey(row.provider, row.event_id);
    }
  }

  // 2. events, sorted by key, each under its own advisory lock.
  for (const k of [...eventKeys.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => v)) {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 3))', [`event:${tx.environmentId}:${k.provider}:${k.eventId}`]);
    const up = await c.query(REFRESH_EVENT, [tx.projectId, tx.environmentId, k.provider, k.eventId, nowIso]);
    if (up.rowCount === 0) {
      await c.query('DELETE FROM events WHERE environment_id = $1 AND provider = $2 AND event_id = $3', [tx.environmentId, k.provider, k.eventId]);
    }
  }

  // 3. calls (sorted by delivery, seq).
  const calls = deliveryRecords.filter((r): r is CallRecord => r.kind === 'call').sort((a, b) => (a.delivery_id === b.delivery_id ? a.seq - b.seq : a.delivery_id < b.delivery_id ? -1 : 1));
  for (const r of calls) {
    const body = { method: r.method, host: r.host, status: r.status ?? null, ms: r.ms, t: r.timeout_set, o: r.outcome, cc: r.content_class ?? null, size: r.size ?? null, label: r.label ?? null };
    await c.query(UPSERT_CALL, [
      tx.projectId, tx.environmentId, r.delivery_id, r.seq, r.method, r.host, r.status ?? null, r.ms, r.timeout_set, r.outcome,
      r.content_class ?? null, r.size ?? null, r.label ?? null, canonHash(body),
    ]);
  }

  // 4. sdk health (cumulative per instance → GREATEST).
  const health = records.filter((r): r is SdkHealthRecord => r.kind === 'sdk_health').sort((a, b) => (a.sdk_instance < b.sdk_instance ? -1 : 1));
  for (const r of health) {
    await c.query(UPSERT_HEALTH, [tx.projectId, tx.environmentId, r.sdk_instance, r.dropped, r.retried, r.last_error_code ?? null, nowIso]);
  }

  // 4b. config reports (P2.5, P3.4): names, labels and host names only. Same batch, later record wins per key. Caps per environment
  // under one lock (sorted keys → consistent row order); what is over a cap is dropped and counted. The state job is deduped while
  // pending and reads CURRENT rows, so a replayed or reordered batch cannot make it decide differently.
  let configOverflow = 0;
  const configRecords = records.filter((r): r is ConfigRecord => r.kind === 'config');
  if (configRecords.length > 0) {
    const names = new Map<string, { name: string; present: boolean; instance: string }>();
    const scoped = new Map<string, { deploy: string; name: string; present: boolean; instance: string }>();
    const urls = new Map<string, { deploy: string; label: string; host: string; scheme: string; instance: string }>();
    for (const r of configRecords) {
      for (const n of r.checked) {
        const row = { name: n, present: !r.missing.includes(n), instance: r.sdk_instance };
        if (r.deploy_env === undefined) names.set(n, row);
        else scoped.set(`${r.deploy_env} ${n}`, { ...row, deploy: r.deploy_env });
      }
      const deploy = r.deploy_env ?? 'unknown';
      for (const u of r.urls ?? []) urls.set(`${deploy} ${u.label}`, { deploy, label: u.label, host: u.host, scheme: u.scheme, instance: r.sdk_instance });
    }
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 5))', [`config:${tx.environmentId}`]);

    // Keeps the keys that are already stored plus new ones while there is room.
    const capped = async <T>(wanted: Map<string, T>, cap: number, storedSql: string): Promise<T[]> => {
      if (wanted.size === 0) return [];
      const stored = new Set((await c.query<{ key: string }>(storedSql, [tx.environmentId])).rows.map((x) => x.key));
      let room = cap - stored.size;
      const keys = [...wanted.keys()].sort().filter((k) => stored.has(k) || room-- > 0);
      configOverflow += wanted.size - keys.length;
      return keys.map((k) => wanted.get(k) as T);
    };
    const legacy = await capped(names, CONFIG_LIMITS.maxNamesPerEnvironment, 'SELECT name AS key FROM config_reports WHERE environment_id = $1');
    const perDeploy = await capped(scoped, CONFIG_LIMITS.maxNamesPerEnvironment, "SELECT deploy_env || ' ' || name AS key FROM config_deploy_reports WHERE environment_id = $1");
    const addresses = await capped(urls, CONFIG_LIMITS.maxUrlsPerEnvironment, "SELECT deploy_env || ' ' || label AS key FROM config_url_reports WHERE environment_id = $1");

    if (legacy.length > 0) {
      await c.query(UPSERT_CONFIG, [
        tx.projectId, tx.environmentId, nowIso, legacy.map((x) => x.name), legacy.map((x) => x.present), legacy.map((x) => x.instance),
      ]);
    }
    if (perDeploy.length > 0) {
      await c.query(UPSERT_CONFIG_DEPLOY, [
        tx.projectId, tx.environmentId, nowIso, perDeploy.map((x) => x.deploy), perDeploy.map((x) => x.name), perDeploy.map((x) => x.present), perDeploy.map((x) => x.instance),
      ]);
    }
    if (addresses.length > 0) {
      await c.query(UPSERT_CONFIG_URL, [
        tx.projectId, tx.environmentId, nowIso, addresses.map((x) => x.deploy), addresses.map((x) => x.label), addresses.map((x) => x.host),
        addresses.map((x) => x.scheme), addresses.map((x) => x.instance),
      ]);
    }
    if (legacy.length + perDeploy.length + addresses.length > 0) {
      await c.query(
        `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
         VALUES ($1, 'config', jsonb_build_object('environment_id', $2::text), 'config:' || $2::text, $3::timestamptz, $3::timestamptz)
         ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
        [tx.projectId, tx.environmentId, nowIso],
      );
    }
  }

  // 5. outbox: one pending detect job per touched delivery (dedupe by partial unique index, same tx).
  if (ids.length > 0) {
    await c.query(
      `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
       SELECT $1, 'detect', jsonb_build_object('environment_id', $2::text, 'delivery_id', d), $2::text || ':' || d, $3::timestamptz, $3::timestamptz
       FROM unnest($4::text[]) AS d
       ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
      [tx.projectId, tx.environmentId, nowIso, ids],
    );
  }

  // 5b. route telemetry (ADR 006): counts only, own daily cap so it can never crowd out webhook records.
  const requestOverflow = await applyRequests(tx, records.filter((r): r is RequestRecord => r.kind === 'request'), ctx.now, ctx.requestsPerDay);

  await applyExpectations(tx, records.filter((r): r is ExpectRecord => r.kind === 'expect'), ctx.now);

  // 6. usage + quota LAST (hot row lock held shortest). Over quota → throw → whole batch rolls back (nothing half-applied).
  if (newDeliveries > ctx.deliveriesPerDay) throw new PermanentError('quota_exceeded');
  if (newDeliveries > 0 || ctx.strippedFields > 0 || ctx.rejectedRecords > 0 || eventTypeOverflow > 0) {
    const u = await c.query(
      `INSERT INTO daily_usage AS u (project_id, day, deliveries, stripped_fields, rejected_records, event_type_overflow)
       VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC')::date, $3, $4, $5, $6)
       ON CONFLICT (project_id, day) DO UPDATE SET
         deliveries = u.deliveries + EXCLUDED.deliveries, stripped_fields = u.stripped_fields + EXCLUDED.stripped_fields,
         rejected_records = u.rejected_records + EXCLUDED.rejected_records, event_type_overflow = u.event_type_overflow + EXCLUDED.event_type_overflow
       WHERE EXCLUDED.deliveries = 0 OR u.deliveries + EXCLUDED.deliveries <= $7`,
      [tx.projectId, nowIso, newDeliveries, ctx.strippedFields, ctx.rejectedRecords, eventTypeOverflow, ctx.deliveriesPerDay],
    );
    if (u.rowCount === 0) throw new PermanentError('quota_exceeded');
  }
  return { newDeliveries, eventTypeOverflow, configOverflow, requestOverflow };
}

/** Visible quota hit (I14): own tiny tx after the rejected batch rolled back. Failure here must not mask the 429. */
export async function recordPing(pool: Pool, identity: { projectId: string; environmentId: string; env: 'test' | 'live' }, now: Date): Promise<void> {
  await withIngestTx(pool, identity, async (tx) => {
    // Atomic upsert (one row per environment): concurrent or repeated pings only move the times outwards.
    await clientOf(tx).query(
      `INSERT INTO env_pings (project_id, environment_id, first_ping_at, last_ping_at) VALUES ($1, $2, $3, $3)
       ON CONFLICT (environment_id) DO UPDATE SET
         first_ping_at = LEAST(env_pings.first_ping_at, EXCLUDED.first_ping_at),
         last_ping_at = GREATEST(env_pings.last_ping_at, EXCLUDED.last_ping_at)`,
      [identity.projectId, identity.environmentId, now.toISOString()],
    );
  });
}

export async function recordQuotaHit(pool: Pool, identity: { projectId: string; environmentId: string; env: 'test' | 'live' }, now: Date): Promise<void> {
  await withIngestTx(pool, identity, async (tx) => {
    await clientOf(tx).query(
      `INSERT INTO daily_usage AS u (project_id, day, quota_hits) VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC')::date, 1)
       ON CONFLICT (project_id, day) DO UPDATE SET quota_hits = u.quota_hits + 1`,
      [tx.projectId, now.toISOString()],
    );
  });
}

/** Cheap tenant ping for POST /v1/ping: proves the key works and which environment it writes to. */
export function describeIngestTx(tx: IngestTx): { projectId: string; environmentId: string; env: 'test' | 'live' } {
  return { projectId: tx.projectId, environmentId: tx.environmentId, env: tx.env };
}
