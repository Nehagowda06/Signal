# API contract

Source of truth = [docs/openapi.json](docs/openapi.json) (generated from zod, `pnpm openapi`); TypeScript types = `src/lib/api-types.d.ts`. This file does **not** define shapes. It records how the current frontend adapters differ from the real API, so wiring changes the **frontend** (never invent a backend field to fit a mock). Details per area: docs/dashboard-api.md, docs/monitor.md, docs/alerts.md.

`P` = `/v1/projects/{projectId}` · `E` = `P/environments/{env}` (`env` = `test` | `live`).

## Before any screen can use the real API

1. **Base path.** Routes start `/v1/…`. Frontend default `VITE_API_BASE_URL=/api` + paths without `/v1` → set base to end in `/v1`.
2. **Auth.** API needs `Authorization: Bearer <Supabase access JWT>`. `apiClient.js` sends cookies, no header; `authAdapter.js` = preview stub. Supabase browser client not integrated.
3. **Origin.** API sends no CORS headers → serve dashboard + API on one origin (proxy), or add a dashboard-origin allowlist to the API.
4. **Errors.** Body = `{ error: { code, message, request_id } }`. `apiClient.js` reads `payload.message`. 429/503 may carry `Retry-After`. Not owned / unknown id = 404.
5. **Lists.** `{ items, nextCursor }`, keyset `cursor` + `limit`. No `total`, no `q` search.

## Frontend call → real route

### Projects, keys, onboarding, settings

| Frontend today | Real | Frontend must change |
|---|---|---|
| `GET /project` | `GET P` | project comes from the selected id |
| `PATCH /project` | `PATCH P` `{ name }` | name only (no `env`); alert email → recipients |
| `GET /projects` · `GET /projects/:id` | `GET /v1/projects` · `GET P` | `workflow` (not `workflowId`); `environments[] = {id, kind}`; no `health`, `workflowLabel`, counters |
| `POST /projects` | `POST /v1/projects` | body `{ name, workflow }` |
| (none) | `DELETE P` | |
| `POST /projects/:id/keys` `{environment}` | `POST E/keys` `{ label }` | env in path; `label` (not `name`); `secret` once |
| `POST /projects/:id/keys/rotate` | `POST E/keys` then `DELETE E/keys/{keyId}` | ≤2 active keys per env; list = `GET E/keys` |
| `PUT /projects/:id/workflow-configuration` | none | keep local or drop |
| `POST /projects/:id/test-events` | none | customer app calls SDK `sendTestEvent()`; poll `GET E/setup` (`firstTestEventAt`) |
| `POST /projects/:id/readiness-checks` | none (P1.11) | show setup status from `GET E/setup` only |
| `GET/PATCH /projects/:id/settings`, `GET/PATCH /settings` | `GET/POST P/alert-recipients`, `DELETE P/alert-recipients/{recipientId}`, `POST P/alert-recipients/{recipientId}/resend`, `GET E/alert-rules`, `PUT E/alert-rules/{kind}`, `POST E/alerts/test` | email must be verified; toggles are per env per kind; recovery mail is automatic; no daily summary; `retentionDays` not exposed; failed mails: `GET P/alerts/undelivered` |
| `POST /settings/api-key/rotate` | see key rotate | |

### Overview, events, checks, incidents

| Frontend today | Real | Frontend must change |
|---|---|---|
| `GET /overview` | `GET E/overview` | 24h/7d counts, incidents, monitors, SDK drops, usage. **No time series** (`volume` chart has no data) |
| `GET /events` · `/events/:id` | `GET E/deliveries` · `GET E/deliveries/{deliveryId}` | see field map |
| `POST /events/:id/replay` | none (no replay) | remove button |
| `GET /events/export.csv` | none | remove |
| `GET/POST /checks` | `GET/POST E/monitors` | GET only (no `method`); `intervalSeconds` ≥ 60; `expectedStatus` = array, e.g. `[200]`, returned as `[{from,to}]` |
| (none) | `GET P/monitors/{monitorId}` | |
| `PATCH /checks/:id` `{paused}` | `PATCH P/monitors/{monitorId}` `{ enabled }` | inverted flag |
| `DELETE /checks/:id` | `DELETE P/monitors/{monitorId}` | 204, no body |
| `POST /checks/:id/run` | `POST P/monitors/{monitorId}/run` | 202, **no result in reply**: poll `GET P/monitors/{monitorId}/checks` |
| `GET /incidents` | `GET E/incidents` (`status`, `kind`) | per env; no severity filter; status `open` · `acknowledged` · `resolved` |
| `GET /incidents/:id` | `GET P/incidents/{incidentId}` | adds `guide`, `links`; prompt: `GET P/incidents/{incidentId}/fix-prompt?builder=` |
| `PATCH /incidents/:id` `{status:"Resolved"}` | `POST P/incidents/{incidentId}/resolve` (also `…/acknowledge`) | |
| `GET /integrations`, connect, disconnect | none (we hold no customer credentials) | page = SDK setup instructions |

### Field map

| UI field | Real field |
|---|---|
| event `id` · `type` · `status` | `deliveryId` · `eventType` · `outcome` (`processed` \| `failed` \| `skipped_duplicate` \| null = in progress) + `flags` |
| event `code` · `duration` · `signature` | `httpStatusReturned` · `durationMs` · `signature` (`valid` \| `invalid` \| `not_checked`) |
| event `detail` | detail only: `errorMessage`, `rejectReason`; list has `errorCode`, `errorClass` |
| event `endpoint`, `attempt`, `requestId` | none. Repeat runs of one event = `relatedDeliveries` |
| check `status` · `latency` · `last` | `state` (`unknown` \| `up` \| `down`) · `lastMs` · `lastCheckedAt` |
| check `uptime`, `region` | none: remove, do not compute from partial data |
| incident title · `events` · `started` | `fix.title` · `occurrenceCount` · `firstSeenAt` |
| incident `description` · `impact`, `source`, `route` | `guide.observed` (detail) · none |

All stored strings (names, URLs, errors, event types) are untrusted: render as text.

## Telemetry ingestion (SDK, API key only)

`POST /v1/ping` and `POST /v1/ingest` (batch of records). Use the SDK (`packages/sdk`). The old `POST /v1/webhook-events` does not exist; the snippet in `src/pages/Integrations.jsx` shows it and must be replaced.

## Open backend gaps (P1.9)

(Own audit log: `GET /v1/me/audit-log`, no frontend screen yet.)
