import {
  acknowledgeProjectIncident, DELIVERY_OUTCOME_FILTERS, getDelivery, getOverview, getProjectIncident, getSetupStatus, listDeliveries, listIncidentLinks,
  listIncidents, listReadiness, resolveProjectIncident, runReadiness, withUserTx,
  type DeliveryDetail, type DeliverySummary, type IncidentView, type Pool,
  listConfigState, listRoutes,
} from '@signal/db';
import {
  BUILDER_LABEL, BUILDERS, buildFixPrompt, ENV_KINDS, FIX_CATALOG_VERSION, fixGuide, INCIDENT_KINDS, PermanentError, PROVIDER_RE, readinessView, scrubText, subjectText,
  type Clock, type Config, type EvidenceValue,
} from '@signal/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authOf } from '../auth/plugin';
import { projectOf } from '../authz';
import { boolQuery, decodeCursor, pageOf, pageQuery } from '../page';

// Dashboard READ side + incident acknowledge/resolve (P1.9a). Every route: JWT + project ownership via the choke point
// (config.authz 'dashboard:project'); repos re-check the child row belongs to that project. Output is SHAPED here: no internal
// columns (project/environment ids, evidence blobs, lease data). Stored strings are UNTRUSTED (they came from customer apps or
// monitored URLs): they were scrubbed at ingest and are scrubbed again here; the frontend renders them as text only.

const envParam = z.enum(ENV_KINDS);
const uuid = z.uuid();
const incidentKind = z.enum(INCIDENT_KINDS);
const SIGNATURES = ['valid', 'invalid', 'not_checked'] as const;

export const incidentsQuery = z
  .object({
    ...pageQuery,
    status: z.enum(['open', 'acknowledged', 'resolved', 'active']).optional(),
    kind: incidentKind.optional(),
  })
  .strict();

export const deliveriesQuery = z
  .object({
    ...pageQuery,
    provider: z.string().regex(PROVIDER_RE).optional(),
    eventType: z.string().min(1).max(100).regex(/^[^\p{Cc}\p{Cf}]+$/u).optional(),
    outcome: z.enum(DELIVERY_OUTCOME_FILTERS).optional(),
    signature: z.enum(SIGNATURES).optional(),
    synthetic: boolQuery.optional(),
    conflict: boolQuery.optional(),
    envMismatch: boolQuery.optional(),
  })
  .strict();

export const promptQuery = z.object({ builder: z.enum(BUILDERS) }).strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new PermanentError('invalid_request');
  return r.data;
}

/** Path segments that do not parse are "no such resource", not a validation error (same answer as an unknown id). */
function pathId(input: unknown, key: string): string {
  const r = uuid.safeParse((input as Record<string, unknown>)[key]);
  if (!r.success) throw new PermanentError('not_found');
  return r.data;
}
function pathEnv(input: unknown): z.infer<typeof envParam> {
  const r = envParam.safeParse((input as { env?: unknown }).env);
  if (!r.success) throw new PermanentError('not_found');
  return r.data;
}

/** Evidence is stored as small JSON; only primitives can reach the guide (anything else is dropped, never stringified). */
function primitives(rec: Record<string, unknown> | null): Record<string, EvidenceValue> {
  const out: Record<string, EvidenceValue> = {};
  if (rec === null) return out;
  for (const [k, v] of Object.entries(rec)) {
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

const guideOf = (i: IncidentView) => fixGuide({ kind: i.kind, evidence: primitives(i.lastEvidence) });

function incidentView(i: IncidentView): Record<string, unknown> {
  const g = guideOf(i);
  return {
    id: i.id, env: i.env, kind: i.kind, subjectKey: subjectText(i.kind, i.subjectKey), severity: i.severity, basis: i.basis, confidence: i.confidence,
    status: i.status, occurrenceCount: i.occurrenceCount, firstSeenAt: i.firstSeenAt, lastSeenAt: i.lastSeenAt, acknowledgedAt: i.acknowledgedAt,
    resolvedAt: i.resolvedAt, resolvedBy: i.resolvedBy, previousIncidentId: i.previousIncidentId,
    fix: { code: g.code, title: g.title, generic: g.generic },
  };
}

const text = (v: string | null, max: number): string | null => (v === null ? null : scrubText(v, max));

function deliverySummaryView(d: DeliverySummary): Record<string, unknown> {
  return {
    deliveryId: d.deliveryId, provider: d.provider, eventId: d.eventId, eventType: d.eventType, signature: d.signature, outcome: d.outcome,
    httpStatusReturned: d.httpStatusReturned, durationMs: d.durationMs, errorCode: text(d.errorCode, 64), errorClass: text(d.errorClass, 64),
    flags: { synthetic: d.synthetic, conflict: d.conflict, envMismatch: d.envMismatch, clockSuspect: d.clockSuspect },
    receivedAt: d.receivedAt, lastReceivedAt: d.lastReceivedAt,
  };
}

/** steps is validated at ingest ({name, ok, ms, rows?, code?}); re-projected here so nothing else can ride along. */
function stepsView(raw: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(raw)) return null;
  const out: Record<string, unknown>[] = [];
  for (const s of raw.slice(0, 20)) {
    if (typeof s !== 'object' || s === null) continue;
    const o = s as Record<string, unknown>;
    if (typeof o.name !== 'string' || typeof o.ok !== 'boolean') continue;
    out.push({
      name: scrubText(o.name, 64), ok: o.ok, ms: typeof o.ms === 'number' ? o.ms : null,
      ...(typeof o.rows === 'number' ? { rows: o.rows } : {}), ...(typeof o.code === 'string' ? { code: scrubText(o.code, 64) } : {}),
    });
  }
  return out;
}

function deliveryDetailView(d: DeliveryDetail): Record<string, unknown> {
  return {
    ...deliverySummaryView(d),
    rejectReason: text(d.rejectReason, 64), errorMessage: text(d.errorMessage, 500), steps: stepsView(d.steps), startedAt: d.startedAt,
    sdk: { version: text(d.sdkVersion, 64), runtime: text(d.sdkRuntime, 64) }, release: text(d.release, 100), deployEnv: text(d.deployEnv, 64),
    livemode: d.livemode, objectType: text(d.objectType, 64), objectId: text(d.objectId, 100),
    calls: d.calls.map((k) => ({
      seq: k.seq, method: scrubText(k.method, 16), host: scrubText(k.host, 255), status: k.status, ms: k.ms, timeoutSet: k.timeoutSet,
      outcome: scrubText(k.outcome, 32), contentClass: text(k.contentClass, 32), size: k.size, label: text(k.label, 64), conflict: k.conflict,
    })),
    relatedDeliveries: d.related.map(deliverySummaryView),
    incidents: d.incidents,
  };
}

const LINKS_MAX = 50;

export function dashboardRoutes(scope: FastifyInstance, deps: { config: Config; pool: Pool; clock: Clock }): void {
  const { config, pool, clock } = deps;
  const base = '/v1/projects/:projectId';
  const auth = { config: { authz: 'dashboard:project' as const } };
  const noStore = (reply: { header: (k: string, v: string) => unknown }): void => void reply.header('cache-control', 'no-store');

  // ---- environment views -------------------------------------------------------------------------------------------

  scope.get(`${base}/environments/:env/overview`, auth, async (req, reply) => {
    const env = pathEnv(req.params);
    noStore(reply);
    const o = await withUserTx(pool, authOf(req).userId, (tx) => getOverview(tx, { projectId: projectOf(req).id, env, now: clock.now() }));
    return { ...o, usageToday: { ...o.usageToday, deliveriesLimit: config.ingestDeliveriesPerDay } };
  });

  scope.get(`${base}/environments/:env/setup`, auth, async (req, reply) => {
    const env = pathEnv(req.params);
    noStore(reply);
    return withUserTx(pool, authOf(req).userId, (tx) => getSetupStatus(tx, { projectId: projectOf(req).id, env }));
  });

  // Readiness (P1.11): stored results; POST recomputes them from current data first. A check with no result is unknown.
  const readinessOf = (stored: Parameters<typeof readinessView>[0]) => {
    const checks = readinessView(stored);
    const count = (s: 'pass' | 'fail' | 'unknown'): number => checks.filter((c) => c.status === s).length;
    return { summary: { pass: count('pass'), fail: count('fail'), unknown: count('unknown') }, checks };
  };
  scope.get(`${base}/environments/:env/readiness`, auth, async (req, reply) => {
    const env = pathEnv(req.params);
    noStore(reply);
    return readinessOf(await withUserTx(pool, authOf(req).userId, (tx) => listReadiness(tx, { projectId: projectOf(req).id, env })));
  });
  scope.post(`${base}/environments/:env/readiness`, auth, async (req, reply) => {
    const env = pathEnv(req.params);
    noStore(reply);
    return readinessOf(await withUserTx(pool, authOf(req).userId, (tx) =>
      runReadiness(tx, { projectId: projectOf(req).id, env, now: clock.now(), windowMs: config.readinessWindowMs })));
  });

  // P2.5 + P3.4: the setting names and address host names the customer's function last reported (never values). Bounded, so not paged.
  scope.get(`${base}/environments/:env/function-settings`, auth, async (req, reply) => {
    const env = pathEnv(req.params);
    noStore(reply);
    return withUserTx(pool, authOf(req).userId, (tx) => listConfigState(tx, { projectId: projectOf(req).id, env }));
  });

  // P3.5: route counts of the last 24 hours, per deployment. Bounded by the route cap, so not paged.
  scope.get(`${base}/environments/:env/routes`, auth, async (req, reply) => {
    const env = pathEnv(req.params);
    noStore(reply);
    return { items: await withUserTx(pool, authOf(req).userId, (tx) => listRoutes(tx, { projectId: projectOf(req).id, env, now: clock.now() })) };
  });

  scope.get(`${base}/environments/:env/deliveries`, auth, async (req) => {
    const env = pathEnv(req.params);
    const q = parse(deliveriesQuery, req.query);
    const page = await withUserTx(pool, authOf(req).userId, (tx) =>
      listDeliveries(tx, {
        projectId: projectOf(req).id, env, provider: q.provider, eventType: q.eventType, outcome: q.outcome, signature: q.signature,
        synthetic: q.synthetic, conflict: q.conflict, envMismatch: q.envMismatch,
        after: q.cursor === undefined ? undefined : decodeCursor(q.cursor), limit: q.limit,
      }),
    );
    return pageOf(page, deliverySummaryView);
  });

  scope.get(`${base}/environments/:env/deliveries/:deliveryId`, auth, async (req) => {
    const env = pathEnv(req.params);
    const deliveryId = pathId(req.params, 'deliveryId');
    return deliveryDetailView(await withUserTx(pool, authOf(req).userId, (tx) => getDelivery(tx, projectOf(req).id, env, deliveryId)));
  });

  scope.get(`${base}/environments/:env/incidents`, auth, async (req) => {
    const env = pathEnv(req.params);
    const q = parse(incidentsQuery, req.query);
    const page = await withUserTx(pool, authOf(req).userId, (tx) =>
      listIncidents(tx, {
        projectId: projectOf(req).id, env, status: q.status, kind: q.kind, after: q.cursor === undefined ? undefined : decodeCursor(q.cursor), limit: q.limit,
      }),
    );
    return pageOf(page, incidentView);
  });

  // ---- one incident ------------------------------------------------------------------------------------------------

  scope.get(`${base}/incidents/:incidentId`, auth, async (req) => {
    const id = pathId(req.params, 'incidentId');
    const projectId = projectOf(req).id;
    const { inc, links } = await withUserTx(pool, authOf(req).userId, async (tx) => ({
      inc: await getProjectIncident(tx, projectId, id),
      links: await listIncidentLinks(tx, projectId, id, LINKS_MAX),
    }));
    const g = guideOf(inc);
    return {
      ...incidentView(inc),
      guide: { catalogVersion: g.v, code: g.code, via: g.via, generic: g.generic, title: g.title, observed: g.observed, causes: g.causes, steps: g.steps, evidence: g.evidence, notes: g.notes },
      links: links.map((l) => ({ provider: l.provider, eventId: l.eventId, deliveryId: l.deliveryId, createdAt: l.createdAt })),
    };
  });

  // Copy-fix-prompt for one builder. Built per request (random fence); never cached.
  scope.get(`${base}/incidents/:incidentId/fix-prompt`, auth, async (req, reply) => {
    const id = pathId(req.params, 'incidentId');
    const q = parse(promptQuery, req.query);
    const inc = await withUserTx(pool, authOf(req).userId, (tx) => getProjectIncident(tx, projectOf(req).id, id));
    noStore(reply);
    return {
      catalogVersion: FIX_CATALOG_VERSION, builder: q.builder, builderLabel: BUILDER_LABEL[q.builder],
      prompt: buildFixPrompt({ builder: q.builder, env: inc.env, kind: inc.kind, guide: guideOf(inc) }),
    };
  });

  // Idempotent: repeating a transition returns the current record unchanged (no second audit row, no second recovery mail).
  scope.post(`${base}/incidents/:incidentId/acknowledge`, auth, async (req) => {
    const id = pathId(req.params, 'incidentId');
    const { userId } = authOf(req);
    return incidentView(await withUserTx(pool, userId, (tx) => acknowledgeProjectIncident(tx, projectOf(req).id, id, clock.now(), req.id)));
  });

  scope.post(`${base}/incidents/:incidentId/resolve`, auth, async (req) => {
    const id = pathId(req.params, 'incidentId');
    const { userId } = authOf(req);
    return incidentView(await withUserTx(pool, userId, (tx) => resolveProjectIncident(tx, projectOf(req).id, id, clock.now(), req.id)));
  });
}
