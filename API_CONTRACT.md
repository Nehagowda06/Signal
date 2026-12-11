# Proposed API contract boundary

This contract is a frontend integration guide, not a claim that a backend currently exists. The current adapter is `src/lib/dataSource.js`; keep the response shapes below stable when implementing the backend.

Base URL: `VITE_API_BASE_URL` (default `/api`)

## Project

- `GET /project` → `{ id, name, env, region, apiKeyMasked }`
- `PATCH /project` body `{ name, env, alertEmail }` → updated project

## Webhook events

- `GET /events?status=&provider=&q=&cursor=` → `{ items: Event[], total, nextCursor }`
- `GET /events/:id` → `EventDetail`
- `POST /events/:id/replay` → `{ id, status: "Queued", queuedAt }`
- `GET /events/export.csv?...` → CSV stream

Suggested event fields: `id`, `provider`, `type`, `status`, `httpStatus`, `receivedAt`, `durationMs`, `endpoint`, `attempt`, `signatureResult`, `sanitizedError`, `environment`, `requestId`. The frontend adapter normalizes `httpStatus` to `code`, `durationMs` to `duration`, and the other service fields to the UI's display shape. Never store full request bodies or secrets by default.

## API checks

- `GET /checks` → `{ items: Check[] }`
- `POST /checks` body `{ name, url, method, intervalSeconds, expectedStatus, expectedJsonAssertions }` → `Check`
- `POST /checks/:id/run` → `CheckRun`
- `PATCH /checks/:id` body `{ paused }` → `Check`
- `DELETE /checks/:id` → `{ deleted: true }`

The frontend check form sends `intervalSeconds` and `expectedStatus`; the adapter converts its display interval to seconds. The UI normalizes check responses to `latency`, `uptime`, `interval`, `expected` and `last`.

Check runner security requirements: allow only supported public HTTP(S) targets; resolve and validate all DNS answers; block loopback, private, link-local, reserved and cloud metadata ranges; revalidate at connection time to mitigate DNS rebinding; restrict redirects; impose connection/read timeouts and response-size limits; use outbound network controls. Never allow arbitrary internal network access.

## Incidents

- `GET /incidents?status=&severity=` → `{ items: Incident[] }`
- `GET /incidents/:id` → `IncidentDetail`
- `PATCH /incidents/:id` body `{ status: "Resolved" }` → `Incident`

## Integrations and settings

- `GET /integrations` → `{ items: Integration[] }`
- `POST /integrations/:provider/connect` → provider connection state
- `DELETE /integrations/:provider/connect` → provider disconnected state
- `GET /settings` → project settings with masked secrets
- `PATCH /settings` → updated notification preferences and project metadata
- `POST /settings/api-key/rotate` → one-time new credential response

## Suggested telemetry ingestion (SDK boundary)

`POST /v1/webhook-events`

```json
{
  "eventId": "evt_provider_123",
  "provider": "stripe",
  "eventType": "checkout.session.completed",
  "signatureValid": true,
  "outcome": "processed",
  "durationMs": 182,
  "environment": "production",
  "sanitizedError": null
}
```

Signature validity is reported by the customer application after it verifies the provider signature. The SDK should send telemetry asynchronously/non-blockingly so telemetry failures never interfere with the customer's webhook response. Authenticate ingestion separately from internal scheduled API checks.


## Projects, environments, onboarding and settings

- `GET /projects` → `{ items: Project[] }`
- `POST /projects` body `{ name, workflowId }` → `Project` with canonical `id` and exactly two environments (`test`, `live`) created atomically.
- `GET /projects/:projectId` → `Project`
- `GET /projects/:projectId/settings` → `{ alertEmail, notifications, retentionDays }`; never return credential secrets.
- `PATCH /projects/:projectId/settings` body `{ alertEmail, notifications }` → updated settings.
- `PUT /projects/:projectId/workflow-configuration` body `{ workflowId, environment, ...nonSecretConfiguration }` → persisted configuration metadata. Reject secret values and validate all declared URLs server-side.
- `POST /projects/:projectId/keys` body `{ environment }` → `{ id, name, secret, createdAt }`. `secret` is returned once only; persist only a cryptographic hash server-side.
- `POST /projects/:projectId/keys/rotate` body `{ environment }` → same one-time response shape.
- `POST /projects/:projectId/test-events` body `{ environment }` → `{ accepted, eventId, receivedAt, environment }`; only confirm receipt after durable ingestion.
- `POST /projects/:projectId/readiness-checks` body `{ environment }` → `{ checks: [{ id, label, status: "pass" | "fail" | "unknown", evidence }] }`.

All project routes require an authenticated session and project-level tenant authorization. The API must derive the tenant/user identity from the session, not request bodies. Test and Live data and credentials must remain isolated.
