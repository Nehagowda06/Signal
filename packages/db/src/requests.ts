import {
  EXPECT_LIMITS, HIST_SIZE, latencyBucket, PermanentError, percentileBound, ROUTE_LIMITS, ROUTE_OVERFLOW, routeTemplate,
  type DeployEnv, type EnvKind, type EvidenceValue, type ExpectRecord, type Finding, type IncidentKind, type RequestRecord,
} from '@signal/shared';
import { enqueueAlert, recordFindings } from './detect';
import type { Pool } from './pool';
import { clientOf, scopedTx, withWorkerTx, type IngestTx, type UserTx, type WorkerTx } from './tx';

// Route telemetry (ADR 006): counts per 5-minute bucket, never a request log. Replays are harmless (request_seen), buckets
// use the SERVER receive time (I13), and every state rule reads current rows, so job order does not matter.

const bucketOf = (t: Date): string => new Date(Math.floor(t.getTime() / ROUTE_LIMITS.bucketMs) * ROUTE_LIMITS.bucketMs).toISOString();

interface Tally {
  deploy: string; route: string; method: string;
  total: number; ok: number; client: number; server: number; auth: number; slow: number; incomplete: number;
  hist: number[]; error: string | null; release: string | null;
}
const emptyTally = (deploy: string, route: string, method: string): Tally => ({
  deploy, route, method, total: 0, ok: 0, client: 0, server: 0, auth: 0, slow: 0, incomplete: 0, hist: Array.from({ length: HIST_SIZE }, () => 0), error: null, release: null,
});
const keyOf = (t: { deploy: string; route: string; method: string }): string => `${t.deploy} ${t.method} ${t.route}`;

const UPSERT_STATS = `
INSERT INTO route_stats AS s (project_id, environment_id, deploy_env, route, method, bucket, total, ok, client_err, server_err, auth_fail, slow, incomplete, hist, last_error_code, last_release)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::integer[], $15, $16)
ON CONFLICT (environment_id, deploy_env, route, method, bucket) DO UPDATE SET
  total = s.total + EXCLUDED.total, ok = s.ok + EXCLUDED.ok, client_err = s.client_err + EXCLUDED.client_err, server_err = s.server_err + EXCLUDED.server_err,
  auth_fail = s.auth_fail + EXCLUDED.auth_fail, slow = s.slow + EXCLUDED.slow, incomplete = s.incomplete + EXCLUDED.incomplete,
  hist = ARRAY(SELECT a + b FROM unnest(s.hist, EXCLUDED.hist) AS u(a, b)),
  last_error_code = COALESCE(EXCLUDED.last_error_code, s.last_error_code), last_release = COALESCE(EXCLUDED.last_release, s.last_release)`;

async function writeTallies(c: ReturnType<typeof clientOf>, projectId: string, environmentId: string, bucket: string, tallies: Map<string, Tally>): Promise<void> {
  for (const key of [...tallies.keys()].sort()) { // one lock order for every writer
    const t = tallies.get(key) as Tally;
    await c.query(UPSERT_STATS, [projectId, environmentId, t.deploy, t.route, t.method, bucket, t.total, t.ok, t.client, t.server, t.auth, t.slow, t.incomplete, t.hist, t.error, t.release]);
  }
}

/** Debounced: one pending evaluation per environment (outbox, same tx). */
async function enqueueRouteJob(c: ReturnType<typeof clientOf>, projectId: string, environmentId: string, now: Date): Promise<void> {
  await c.query(
    `INSERT INTO jobs (project_id, queue, payload, dedupe_key, run_after, created_at)
     VALUES ($1, 'route', jsonb_build_object('environment_id', $2::text), 'route:' || $2::text, $3::timestamptz, $4::timestamptz)
     ON CONFLICT (queue, dedupe_key) WHERE status = 'pending' DO NOTHING`,
    [projectId, environmentId, new Date(now.getTime() + 30_000).toISOString(), now.toISOString()],
  );
}

/** Ingest write path. Returns how many requests did not fit under the daily cap (I14: counted, never silent). */
export async function applyRequests(tx: IngestTx, records: readonly RequestRecord[], now: Date, perDay: number = ROUTE_LIMITS.requestsPerDay): Promise<number> {
  if (records.length === 0) return 0;
  const c = clientOf(tx);
  const nowIso = now.toISOString();

  // Cap first, on the whole batch: a replay near the cap may be refused, which is harmless (it was counted the first time).
  const ends = records.filter((r) => r.phase === 'end').length;
  if (ends > 0) {
    const used = (await c.query<{ requests: number }>(
      `INSERT INTO request_usage AS u (project_id, environment_id, day, requests) VALUES ($1, $2, ($3::timestamptz AT TIME ZONE 'UTC')::date, $4)
       ON CONFLICT (environment_id, day) DO UPDATE SET requests = LEAST(u.requests + EXCLUDED.requests, 2000000000) RETURNING requests`,
      [tx.projectId, tx.environmentId, nowIso, ends])).rows[0]?.requests ?? 0;
    if (used > perDay) return records.length;
  }

  // Route names, capped per environment under one lock; the rest is grouped as __other.
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 6))', [`routes:${tx.environmentId}`]);
  const stored = new Set((await c.query<{ route: string }>('SELECT route FROM route_names WHERE environment_id = $1', [tx.environmentId])).rows.map((x) => x.route));
  const named = records.map((r) => ({ ...r, route: routeTemplate(r.route) }));
  let room = ROUTE_LIMITS.routesPerEnvironment - stored.size;
  const kept = new Set<string>();
  for (const name of [...new Set(named.map((r) => r.route))].sort()) if (stored.has(name) || room-- > 0) kept.add(name);
  if (kept.size > 0) {
    await c.query(
      `INSERT INTO route_names AS n (project_id, environment_id, route, last_seen_at) SELECT $1, $2, x, $3::timestamptz FROM unnest($4::text[]) AS x
       ON CONFLICT (environment_id, route) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at`,
      [tx.projectId, tx.environmentId, nowIso, [...kept].sort()]);
  }

  const tallies = new Map<string, Tally>();
  const unsweep: { deploy: string; route: string; method: string; at: Date }[] = [];
  for (const r of [...named].sort((a, b) => a.request_id.localeCompare(b.request_id) || a.phase.localeCompare(b.phase))) {
    const route = kept.has(r.route) ? r.route : ROUTE_OVERFLOW;
    const deploy = r.deploy_env ?? 'unknown';
    const done = r.phase === 'end';
    const inserted = (await c.query(
      `INSERT INTO request_seen (project_id, environment_id, request_id, deploy_env, route, method, received_at, max_ms, done)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (environment_id, request_id) DO NOTHING`,
      [tx.projectId, tx.environmentId, r.request_id, deploy, route, r.method, nowIso, r.max_ms ?? null, done])).rowCount === 1;
    if (!done) continue; // a start counts nothing by itself
    if (!inserted) {
      const finished = (await c.query('UPDATE request_seen SET done = true WHERE environment_id = $1 AND request_id = $2 AND NOT done', [tx.environmentId, r.request_id])).rowCount === 1;
      if (!finished) {
        // Already counted, unless the sweep had given up on it: then the real answer replaces the "never finished" mark.
        const late = (await c.query<{ deploy_env: string; route: string; method: string; received_at: Date }>(
          'UPDATE request_seen SET swept = false WHERE environment_id = $1 AND request_id = $2 AND swept RETURNING deploy_env, route, method, received_at',
          [tx.environmentId, r.request_id])).rows[0];
        if (late === undefined) continue;
        unsweep.push({ deploy: late.deploy_env, route: late.route, method: late.method, at: late.received_at });
      }
    }

    const status = r.status ?? 0;
    const slot = keyOf({ deploy, route, method: r.method });
    const t = tallies.get(slot) ?? emptyTally(deploy, route, r.method);
    tallies.set(slot, t);
    t.total++;
    if (status >= 500) t.server++;
    else if (status >= 400) t.client++;
    else t.ok++;
    if (status === 401 || status === 403) t.auth++;
    if (r.ms !== undefined) {
      const b = latencyBucket(r.ms);
      t.hist[b] = (t.hist[b] ?? 0) + 1;
      if (r.max_ms !== undefined && r.ms >= r.max_ms * ROUTE_LIMITS.nearTimeoutRatio) t.slow++;
    }
    if (status >= 500 && r.error_code !== undefined) t.error = r.error_code;
    if (r.release !== undefined) t.release = r.release;

    if (r.shape !== undefined) {
      await c.query(
        `INSERT INTO route_shapes AS s (project_id, environment_id, deploy_env, route, method, status_class, family, keys, total, first_seen_at, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $9)
         ON CONFLICT (environment_id, deploy_env, route, method, status_class, family) DO UPDATE SET
           total = CASE WHEN s.last_seen_at < $10::timestamptz THEN 1 ELSE LEAST(s.total + 1, 1000000) END, keys = EXCLUDED.keys, last_seen_at = EXCLUDED.last_seen_at`,
        [tx.projectId, tx.environmentId, deploy, route, r.method, Math.floor(status / 100), r.shape.family, r.shape.keys, nowIso,
          new Date(now.getTime() - ROUTE_LIMITS.shapeWindowMs).toISOString()]);
    }
  }

  await writeTallies(c, tx.projectId, tx.environmentId, bucketOf(now), tallies);
  for (const u of unsweep) {
    await c.query(
      'UPDATE route_stats SET incomplete = GREATEST(incomplete - 1, 0) WHERE environment_id = $1 AND deploy_env = $2 AND route = $3 AND method = $4 AND bucket = $5',
      [tx.environmentId, u.deploy, u.route, u.method, bucketOf(u.at)]);
  }
  await enqueueRouteJob(c, tx.projectId, tx.environmentId, now);
  return 0;
}

// ---- outside APIs (P4.4) ---------------------------------------------------------------------------------------

/** Keeps the LATEST verdict per (label, host). A replayed check id never counts twice. */
export async function applyExpectations(tx: IngestTx, records: readonly ExpectRecord[], now: Date): Promise<void> {
  if (records.length === 0) return;
  const c = clientOf(tx);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7))', [`expect:${tx.environmentId}`]);
  const stored = new Set((await c.query<{ key: string }>("SELECT label || ' ' || host AS key FROM third_party_checks WHERE environment_id = $1", [tx.environmentId])).rows.map((x) => x.key));
  for (const r of records) {
    const key = `${r.label} ${r.host}`;
    if (!stored.has(key) && stored.size >= EXPECT_LIMITS.labelsPerEnvironment) continue;
    stored.add(key);
    const bad = r.result === 'mismatch';
    await c.query(
      `INSERT INTO third_party_checks AS t (project_id, environment_id, label, host, result, status, content_class, reasons, missing, extra, check_id, mismatches, mismatched_since, checked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (environment_id, label, host) DO UPDATE SET
         result = EXCLUDED.result, status = EXCLUDED.status, content_class = EXCLUDED.content_class, reasons = EXCLUDED.reasons, missing = EXCLUDED.missing,
         extra = EXCLUDED.extra, check_id = EXCLUDED.check_id, checked_at = EXCLUDED.checked_at,
         mismatches = CASE WHEN EXCLUDED.result = 'match' THEN 0 ELSE LEAST(t.mismatches + 1, 1000000) END,
         mismatched_since = CASE WHEN EXCLUDED.result = 'match' THEN NULL ELSE COALESCE(t.mismatched_since, EXCLUDED.mismatched_since) END
       WHERE t.check_id <> EXCLUDED.check_id`,
      [tx.projectId, tx.environmentId, r.label, r.host, r.result, r.status ?? null, r.content_class ?? null, r.reasons.join(', '), r.missing.join(', '), r.extra.join(', '),
        r.check_id, bad ? 1 : 0, bad ? now.toISOString() : null, now.toISOString()]);
  }
  await enqueueRouteJob(c, tx.projectId, tx.environmentId, now);
}

// ---- never finished -------------------------------------------------------------------------------------------------

/** Mark overdue requests (bounded per call) and count them. Idempotent: only the writer that flips `done` counts. */
export async function sweepRequests(pool: Pool, o: { now: Date; limit: number }): Promise<{ swept: number }> {
  const due = await scopedTx(pool, {}, async (c) => (await c.query<{ project_id: string; environment_id: string; request_id: string }>(
    `SELECT project_id, environment_id, request_id FROM request_seen
     WHERE NOT done AND received_at < $1::timestamptz - make_interval(secs => (COALESCE(max_ms, $2::integer) + $3::integer) / 1000.0)
     ORDER BY received_at LIMIT $4`,
    [o.now.toISOString(), ROUTE_LIMITS.defaultDeadlineMs, ROUTE_LIMITS.graceMs, o.limit])).rows);
  const byEnv = new Map<string, { projectId: string; environmentId: string; ids: string[] }>();
  for (const d of due) {
    const g = byEnv.get(d.environment_id) ?? { projectId: d.project_id, environmentId: d.environment_id, ids: [] };
    g.ids.push(d.request_id);
    byEnv.set(d.environment_id, g);
  }
  let swept = 0;
  for (const g of byEnv.values()) {
    swept += await withWorkerTx(pool, g.projectId, async (tx) => {
      const c = clientOf(tx);
      const rows = (await c.query<{ deploy_env: string; route: string; method: string; received_at: Date }>(
        `UPDATE request_seen SET done = true, swept = true WHERE environment_id = $1 AND request_id = ANY($2::uuid[]) AND NOT done
         RETURNING deploy_env, route, method, received_at`, [g.environmentId, g.ids])).rows;
      const buckets = new Map<string, Map<string, Tally>>();
      for (const r of rows) {
        const bucket = bucketOf(r.received_at);
        const tallies = buckets.get(bucket) ?? new Map<string, Tally>();
        buckets.set(bucket, tallies);
        const t = tallies.get(keyOf({ deploy: r.deploy_env, route: r.route, method: r.method })) ?? emptyTally(r.deploy_env, r.route, r.method);
        t.incomplete++;
        tallies.set(keyOf(t), t);
      }
      // The worker may only raise `incomplete`: insert the empty row first, then add.
      for (const [bucket, tallies] of [...buckets].sort(([a], [b]) => a.localeCompare(b))) {
        for (const key of [...tallies.keys()].sort()) {
          const t = tallies.get(key) as Tally;
          const at = [g.environmentId, t.deploy, t.route, t.method, bucket];
          await c.query(
            'INSERT INTO route_stats (project_id, environment_id, deploy_env, route, method, bucket) VALUES ($6, $1, $2, $3, $4, $5) ON CONFLICT DO NOTHING', [...at, g.projectId]);
          await c.query('UPDATE route_stats SET incomplete = incomplete + $6 WHERE environment_id = $1 AND deploy_env = $2 AND route = $3 AND method = $4 AND bucket = $5',
            [...at, t.incomplete]);
        }
      }
      if (rows.length > 0) await enqueueRouteJob(c, g.projectId, g.environmentId, o.now);
      return rows.length;
    });
  }
  return { swept };
}

// ---- rules ----------------------------------------------------------------------------------------------------------

const ROUTE_KINDS = ['route_errors', 'route_slow', 'route_incomplete', 'auth_failure_spike', 'response_inconsistent', 'third_party_unexpected'] as const;
type RouteKind = Extract<IncidentKind, (typeof ROUTE_KINDS)[number]>;

interface Window {
  deploy_env: string; route: string; method: string;
  total: number; server_err: number; auth_fail: number; slow: number; incomplete: number;
  base_total: number; base_auth: number; error_code: string | null; release: string | null;
}

/**
 * Open and close route incidents from the current counts. A route with no traffic in the window is left as it is: we cannot
 * know whether it recovered (unknown is not a pass). Subject = `<deployment>:<METHOD> <route>`.
 */
export async function evaluateRoutes(tx: WorkerTx, environmentId: string, now: Date): Promise<{ opened: number; resolved: number }> {
  const c = clientOf(tx);
  const L = ROUTE_LIMITS;
  const from = bucketOf(new Date(now.getTime() - L.windowMs));
  const baseFrom = bucketOf(new Date(now.getTime() - L.baselineMs));
  const rows = (await c.query<Window>(
    `SELECT deploy_env, route, method,
       COALESCE(sum(total) FILTER (WHERE bucket >= $3), 0)::int AS total,
       COALESCE(sum(server_err) FILTER (WHERE bucket >= $3), 0)::int AS server_err,
       COALESCE(sum(auth_fail) FILTER (WHERE bucket >= $3), 0)::int AS auth_fail,
       COALESCE(sum(slow) FILTER (WHERE bucket >= $3), 0)::int AS slow,
       COALESCE(sum(incomplete) FILTER (WHERE bucket >= $3), 0)::int AS incomplete,
       COALESCE(sum(total) FILTER (WHERE bucket < $3), 0)::int AS base_total,
       COALESCE(sum(auth_fail) FILTER (WHERE bucket < $3), 0)::int AS base_auth,
       (array_agg(last_error_code ORDER BY bucket DESC) FILTER (WHERE last_error_code IS NOT NULL AND bucket >= $3))[1] AS error_code,
       (array_agg(last_release ORDER BY bucket DESC) FILTER (WHERE last_release IS NOT NULL AND bucket >= $3))[1] AS release
     FROM route_stats WHERE environment_id = $1 AND project_id = $2 AND bucket >= $4
     GROUP BY deploy_env, route, method ORDER BY deploy_env, route, method`,
    [environmentId, tx.projectId, from, baseFrom])).rows;

  const findings: Finding[] = [];
  const clear: Record<RouteKind, string[]> = { route_errors: [], route_slow: [], route_incomplete: [], auth_failure_spike: [], response_inconsistent: [], third_party_unexpected: [] };
  const add = (kind: RouteKind, subject: string, severity: Finding['severity'], basis: Finding['basis'], evidence: Record<string, EvidenceValue>): void => {
    findings.push({
      kind, subjectKey: subject, linkKey: `r:${subject}:${bucketOf(now)}`, severity, basis, confidence: basis === 'evidence' ? 'high' : 'medium',
      provider: 'route', eventId: null, deliveryId: null, seenAt: now, evidence,
    });
  };

  for (const r of rows) {
    if (r.total + r.incomplete === 0) continue;
    const subject = `${r.deploy_env}:${r.method} ${r.route}`;
    const base: Record<string, EvidenceValue> = {
      route: `${r.method} ${r.route}`, deploy_env: r.deploy_env, requests: r.total, window_minutes: L.windowMs / 60_000, ...(r.release === null ? {} : { release: r.release }),
    };
    if (r.server_err >= L.errorMin && r.server_err >= r.total * L.errorRatio) add('route_errors', subject, 'high', 'evidence', { ...base, errors: r.server_err, error_code: r.error_code });
    else if (r.server_err === 0 && r.total > 0) clear.route_errors.push(subject);

    if (r.slow >= L.slowMin) add('route_slow', subject, 'low', 'evidence', { ...base, near_timeout: r.slow });
    else if (r.slow === 0 && r.total > 0) clear.route_slow.push(subject);

    if (r.incomplete > 0) add('route_incomplete', subject, 'high', 'hypothesis', { ...base, unfinished: r.incomplete });
    else if (r.total >= L.errorMin) clear.route_incomplete.push(subject);

    const share = r.total === 0 ? 0 : r.auth_fail / r.total;
    const usual = r.base_total >= L.authBaselineMin ? r.base_auth / r.base_total : null;
    const spike = usual === null
      ? r.total >= L.authAloneMin && share >= L.authAloneRatio
      : r.auth_fail >= L.authMin && share >= L.authRatio && share >= usual * L.authFactor;
    if (spike) add('auth_failure_spike', subject, 'high', 'hypothesis', { ...base, refused: r.auth_fail, usual_percent: usual === null ? null : Math.round(usual * 100) });
    else if (r.total >= L.authMin && share < L.authRatio) clear.auth_failure_spike.push(subject);
  }

  const shapes = (await c.query<{ deploy_env: string; route: string; method: string; status_class: number; families: string[]; steady: number }>(
    `SELECT deploy_env, route, method, status_class, array_agg(family ORDER BY family) AS families, count(*) FILTER (WHERE total >= $3)::int AS steady
     FROM route_shapes WHERE environment_id = $1 AND project_id = $2 AND last_seen_at >= $4
     GROUP BY deploy_env, route, method, status_class ORDER BY 1, 2, 3, 4`,
    [environmentId, tx.projectId, L.shapeMin, new Date(now.getTime() - L.shapeWindowMs).toISOString()])).rows;
  const mixed = new Set<string>();
  for (const s of shapes) {
    const subject = `${s.deploy_env}:${s.method} ${s.route}`;
    if (s.steady < 2) continue;
    mixed.add(subject);
    add('response_inconsistent', subject, 'medium', 'evidence', {
      route: `${s.method} ${s.route}`, deploy_env: s.deploy_env, status_class: `${s.status_class}xx`, shapes: s.families.join(', '),
    });
  }
  for (const s of shapes) {
    const subject = `${s.deploy_env}:${s.method} ${s.route}`;
    if (!mixed.has(subject) && s.families.length === 1) clear.response_inconsistent.push(subject);
  }

  const calls = (await c.query<{
    label: string; host: string; result: string; status: number | null; content_class: string | null; reasons: string; missing: string; extra: string; mismatches: number; mismatched_since: Date | null;
  }>('SELECT label, host, result, status, content_class, reasons, missing, extra, mismatches, mismatched_since FROM third_party_checks WHERE environment_id = $1 AND project_id = $2 ORDER BY label, host',
    [environmentId, tx.projectId])).rows;
  for (const t of calls) {
    const subject = `${t.label}@${t.host}`;
    if (t.result === 'match') clear.third_party_unexpected.push(subject);
    else if (t.mismatches >= EXPECT_LIMITS.mismatchesToOpen && t.mismatched_since !== null) {
      findings.push({
        kind: 'third_party_unexpected', subjectKey: subject, linkKey: `t:${subject}:${t.mismatched_since.getTime()}`, severity: 'high', basis: 'evidence', confidence: 'high',
        provider: 'route', eventId: null, deliveryId: null, seenAt: now,
        evidence: { label: t.label, host: t.host, status: t.status, content_class: t.content_class, reasons: t.reasons, missing: t.missing, extra: t.extra },
      });
    }
  }

  const result = { opened: 0, resolved: 0 };
  if (findings.length > 0) result.opened = (await recordFindings(tx, environmentId, findings, now)).opened;
  for (const kind of ROUTE_KINDS) {
    const subjects = clear[kind].filter((s) => !findings.some((f) => f.kind === kind && f.subjectKey === s));
    if (subjects.length === 0) continue;
    const resolved = await c.query<{ id: string }>(
      `UPDATE incidents SET status = 'resolved', resolved_at = $4, resolved_by = 'auto'
       WHERE project_id = $1 AND environment_id = $2 AND kind = $5 AND subject_key = ANY($3::text[]) AND status IN ('open', 'acknowledged') RETURNING id`,
      [tx.projectId, environmentId, subjects, now.toISOString(), kind]);
    for (const x of resolved.rows) await enqueueAlert(tx, x.id, 'resolved', now);
    result.resolved += resolved.rows.length;
  }
  return result;
}

/** `route` job body: one project-scoped tx. */
export function processRouteJob(pool: Pool, o: { projectId: string; environmentId: string; now: Date }): Promise<{ opened: number; resolved: number }> {
  return withWorkerTx(pool, o.projectId, (tx) => evaluateRoutes(tx, o.environmentId, o.now));
}

// ---- dashboard ------------------------------------------------------------------------------------------------------

export interface RouteSummary {
  deployEnv: DeployEnv;
  method: string;
  route: string;
  requests: number;
  errors: number;
  refused: number;
  unfinished: number;
  /** Upper bound of the 95th percentile; over = slower than the largest bound measured. */
  p95: { ms: number; over: boolean } | null;
  release: string | null;
}

/** Last 24 hours per route and deployment (UserTx, RLS owner). Bounded by the route cap. */
export async function listRoutes(tx: UserTx, i: { projectId: string; env: EnvKind; now: Date }): Promise<RouteSummary[]> {
  const c = clientOf(tx);
  const environmentId = (await c.query<{ id: string }>('SELECT id FROM environments WHERE project_id = $1 AND kind = $2', [i.projectId, i.env])).rows[0]?.id;
  if (environmentId === undefined) throw new PermanentError('not_found');
  const rows = (await c.query<{
    deploy_env: DeployEnv; route: string; method: string; requests: number; errors: number; refused: number; unfinished: number; hist: string[] | number[]; release: string | null;
  }>(
    `WITH win AS (SELECT * FROM route_stats WHERE environment_id = $1 AND project_id = $2 AND bucket >= $3)
     SELECT deploy_env, route, method, sum(total)::int AS requests, sum(server_err)::int AS errors, sum(auth_fail)::int AS refused, sum(incomplete)::int AS unfinished,
       (SELECT array_agg(n ORDER BY ord) FROM (SELECT ord, sum(v)::int AS n FROM win h, unnest(h.hist) WITH ORDINALITY AS u(v, ord)
          WHERE h.deploy_env = w.deploy_env AND h.route = w.route AND h.method = w.method GROUP BY ord) t) AS hist,
       (array_agg(last_release ORDER BY bucket DESC) FILTER (WHERE last_release IS NOT NULL))[1] AS release
     FROM win w GROUP BY deploy_env, route, method ORDER BY route, method, deploy_env LIMIT 500`,
    [environmentId, i.projectId, bucketOf(new Date(i.now.getTime() - ROUTE_LIMITS.baselineMs))])).rows;
  return rows.map((r) => ({
    deployEnv: r.deploy_env, method: r.method, route: r.route, requests: r.requests, errors: r.errors, refused: r.refused, unfinished: r.unfinished,
    p95: percentileBound(r.hist.map(Number)), release: r.release,
  }));
}
