import { DELIVERY_OUTCOME_FILTERS } from '@signal/db';
import { BUILDERS, DEPLOY_ENVS, URL_SCHEMES, FIX_CODES, INCIDENT_KINDS, READINESS_CHECK_IDS, READINESS_STATUSES, SEVERITIES } from '@signal/shared';
import { z } from 'zod';
import type { ZodOpenApiPathsObject } from 'zod-openapi';
import { deliveriesQuery, incidentsQuery, promptQuery } from '../src/routes/dashboard';
import { envKind, inEnv, int, json, resourceErrors, session, time, uuid } from './common';

const severity = z.enum(SEVERITIES);
const incidentKind = z.enum(INCIDENT_KINDS);
const incidentStatus = z.enum(['open', 'acknowledged', 'resolved']);
const outcome = z.enum(DELIVERY_OUTCOME_FILTERS).exclude(['in_progress']); // in progress = null
const nstr = z.string().nullable();
const nint = int.nullable();

const counts = z.strictObject({ total: int, processed: int, failed: int, duplicate: int, inProgress: int, rejected: int }).meta({ id: 'DeliveryCounts' });
const overviewSchema = z.strictObject({
  last24h: counts, last7d: counts,
  openIncidents: z.strictObject({ total: int, bySeverity: z.strictObject({ low: int, medium: int, high: int }) }),
  monitors: z.strictObject({
    byState: z.strictObject({ unknown: int.optional(), up: int.optional(), down: int.optional() }),
    down: z.array(z.strictObject({ id: uuid, name: z.string(), lastCheckedAt: time.nullable(), lastErrorCode: nstr })),
  }),
  sdk: z.strictObject({ instances: int, dropped: int, retried: int, lastReportAt: time.nullable() }),
  usageToday: z.strictObject({ deliveries: int, strippedFields: int, rejectedRecords: int, quotaHits: int, eventTypeOverflow: int, deliveriesLimit: int }),
}).meta({ id: 'Overview' });
const setupSchema = z.strictObject({
  activeKeys: int, keyLastUsedAt: time.nullable(), pingSeenAt: time.nullable(), firstTestEventAt: time.nullable(), firstEventAt: time.nullable(), lastEventAt: time.nullable(),
  sdk: z.strictObject({ instances: int, lastReportAt: time.nullable(), version: nstr, runtime: nstr }),
}).meta({ id: 'SetupStatus' });

const deliveryFields = {
  deliveryId: uuid, provider: z.string(), eventId: nstr, eventType: nstr, signature: z.enum(['valid', 'invalid', 'not_checked']),
  outcome: outcome.nullable(), httpStatusReturned: nint, durationMs: nint, errorCode: nstr, errorClass: nstr,
  flags: z.strictObject({ synthetic: z.boolean(), conflict: z.boolean(), envMismatch: z.boolean(), clockSuspect: z.boolean() }),
  receivedAt: time, lastReceivedAt: time,
};
const deliverySchema = z.strictObject(deliveryFields).meta({ id: 'Delivery', description: 'Stored strings are untrusted: render as text.' });
const deliveryDetailSchema = z.strictObject({
  ...deliveryFields,
  rejectReason: nstr, errorMessage: nstr,
  steps: z.array(z.strictObject({ name: z.string(), ok: z.boolean(), ms: nint, rows: int.optional(), code: z.string().optional() })).nullable(),
  startedAt: time.nullable(), sdk: z.strictObject({ version: nstr, runtime: nstr }), release: nstr, deployEnv: nstr,
  livemode: z.boolean().nullable(), objectType: nstr, objectId: nstr,
  calls: z.array(z.strictObject({
    seq: int, method: z.string(), host: z.string(), status: nint, ms: int, timeoutSet: z.boolean(), outcome: z.string(), contentClass: nstr,
    size: nint, label: nstr, conflict: z.boolean(),
  })),
  relatedDeliveries: z.array(deliverySchema),
  incidents: z.array(z.strictObject({ id: uuid, kind: incidentKind, status: incidentStatus, severity })),
}).meta({ id: 'DeliveryDetail' });

const incidentFields = {
  id: uuid, env: envKind, kind: incidentKind, subjectKey: z.string(), severity, basis: z.enum(['evidence', 'hypothesis']),
  confidence: z.enum(['low', 'medium', 'high']), status: incidentStatus, occurrenceCount: int, firstSeenAt: time, lastSeenAt: time,
  acknowledgedAt: time.nullable(), resolvedAt: time.nullable(), resolvedBy: z.enum(['auto', 'user']).nullable(), previousIncidentId: uuid.nullable(),
  fix: z.strictObject({ code: z.enum(FIX_CODES), title: z.string(), generic: z.boolean() }),
};
const incidentSchema = z.strictObject(incidentFields).meta({ id: 'Incident' });
const incidentDetailSchema = z.strictObject({
  ...incidentFields,
  guide: z.strictObject({
    catalogVersion: int, code: z.enum(FIX_CODES), via: z.enum(['pattern', 'kind']), generic: z.boolean(), title: z.string(),
    observed: z.string(), causes: z.array(z.string()), steps: z.array(z.string()),
    evidence: z.array(z.strictObject({ key: z.string(), label: z.string(), value: z.string() })),
    notes: z.partialRecord(z.enum(BUILDERS), z.string()),
  }),
  links: z.array(z.strictObject({ provider: z.string(), eventId: nstr, deliveryId: uuid.nullable(), createdAt: time })),
}).meta({ id: 'IncidentDetail', description: '`guide.observed` is evidence; `guide.causes` are hypotheses. Evidence values are untrusted.' });
const fixPromptSchema = z.strictObject({ catalogVersion: int, builder: z.enum(BUILDERS), builderLabel: z.string(), prompt: z.string() }).meta({ id: 'FixPrompt' });

const readinessSchema = z.strictObject({
  summary: z.strictObject({ pass: int, fail: int, unknown: int }),
  checks: z.array(z.strictObject({
    id: z.enum(READINESS_CHECK_IDS), title: z.string(), severity, status: z.enum(READINESS_STATUSES), checkedAt: time.nullable(),
    evidence: z.array(z.strictObject({ key: z.string(), label: z.string(), value: z.string() })), cannotKnow: z.string(),
    code: z.enum(FIX_CODES).nullable(), observed: nstr, causes: z.array(z.string()), steps: z.array(z.string()),
  })),
}).meta({ id: 'Readiness', description: '`unknown` is not `pass`. `observed` is evidence; `causes` are hypotheses.' });

const functionSettings = z.strictObject({
  items: z.array(z.strictObject({ name: z.string(), present: z.boolean(), reportedAt: time, missingSince: time.nullable(), deployEnv: z.enum(DEPLOY_ENVS).optional() })),
  urls: z.array(z.strictObject({
    label: z.string(), host: z.string(), scheme: z.enum(URL_SCHEMES), deployEnv: z.enum(DEPLOY_ENVS), reportedAt: time,
    reason: z.enum(['local_host', 'tunnel_host', 'preview_host', 'plain_http']).nullable(),
  })),
}).meta({ id: 'FunctionSettings', description: 'Setting names and address host names a function reported. Never values or paths. Missing and wrong-looking first.' });

const page = (item: z.ZodType) => z.strictObject({ items: z.array(item), nextCursor: nstr });
const byDelivery = z.object({ projectId: uuid, env: envKind, deliveryId: uuid });
const byIncident = z.object({ projectId: uuid, incidentId: uuid });
const transition = (operationId: string) => ({
  operationId, security: session, requestParams: { path: byIncident }, description: 'Idempotent.',
  responses: { '200': json(incidentSchema, 'Current record'), ...resourceErrors() },
});

const routesSchema = z.strictObject({
  items: z.array(z.strictObject({
    deployEnv: z.enum(DEPLOY_ENVS), method: z.string(), route: z.string(), requests: int, errors: int, refused: int, unfinished: int,
    p95: z.strictObject({ ms: int, over: z.boolean() }).nullable(), release: z.string().nullable(),
  })),
}).meta({ id: 'ApiRoutes', description: 'Route templates the app reported. p95 is an upper bound from a histogram; over=true means slower than the largest bound.' });

export const dashboardPaths: ZodOpenApiPathsObject = {
  '/v1/projects/{projectId}/environments/{env}/overview': {
    get: { operationId: 'getOverview', security: session, requestParams: { path: inEnv }, responses: { '200': json(overviewSchema, 'Environment overview'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/environments/{env}/setup': {
    get: { operationId: 'getSetupStatus', security: session, requestParams: { path: inEnv }, responses: { '200': json(setupSchema, 'Setup progress'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/environments/{env}/readiness': {
    get: { operationId: 'getReadiness', security: session, requestParams: { path: inEnv }, responses: { '200': json(readinessSchema, 'Last stored results'), ...resourceErrors() } },
    post: { operationId: 'runReadiness', security: session, requestParams: { path: inEnv }, responses: { '200': json(readinessSchema, 'Results computed now'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/environments/{env}/function-settings': {
    get: { operationId: 'listFunctionSettings', security: session, requestParams: { path: inEnv }, responses: { '200': json(functionSettings, 'Latest report per name'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/environments/{env}/routes': {
    get: { operationId: 'listRoutes', security: session, requestParams: { path: inEnv }, responses: { '200': json(routesSchema, 'Route counts of the last 24 hours'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/environments/{env}/deliveries': {
    get: {
      operationId: 'listDeliveries', security: session, requestParams: { path: inEnv, query: deliveriesQuery },
      responses: { '200': json(page(deliverySchema), 'Handler runs, newest first'), ...resourceErrors(400) },
    },
  },
  '/v1/projects/{projectId}/environments/{env}/deliveries/{deliveryId}': {
    get: { operationId: 'getDelivery', security: session, requestParams: { path: byDelivery }, responses: { '200': json(deliveryDetailSchema, 'Delivery'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/environments/{env}/incidents': {
    get: {
      operationId: 'listIncidents', security: session, requestParams: { path: inEnv, query: incidentsQuery },
      responses: { '200': json(page(incidentSchema), 'Newest activity first'), ...resourceErrors(400) },
    },
  },
  '/v1/projects/{projectId}/incidents/{incidentId}': {
    get: { operationId: 'getIncident', security: session, requestParams: { path: byIncident }, responses: { '200': json(incidentDetailSchema, 'Incident'), ...resourceErrors() } },
  },
  '/v1/projects/{projectId}/incidents/{incidentId}/fix-prompt': {
    get: {
      operationId: 'getFixPrompt', security: session, requestParams: { path: byIncident, query: promptQuery },
      responses: { '200': json(fixPromptSchema, 'Copy-fix-prompt for one builder'), ...resourceErrors(400) },
    },
  },
  '/v1/projects/{projectId}/incidents/{incidentId}/acknowledge': { post: transition('acknowledgeIncident') },
  '/v1/projects/{projectId}/incidents/{incidentId}/resolve': { post: transition('resolveIncident') },
};
