# API contract

Source of truth = [docs/openapi.json](docs/openapi.json) (generated from zod, `pnpm openapi`). The same command writes the dashboard's client (`src/lib/api-client.js`) and types (`src/lib/api-types.d.ts`); tests fail on drift. This file does not define shapes. Details per area: docs/dashboard-api.md, docs/monitor.md, docs/alerts.md. UI differences from the old preview: docs/ui-deviations.md.

`P` = `/v1/projects/{projectId}` · `E` = `P/environments/{env}` (`env` = `test` | `live`).

## Rules every screen follows

- **Base URL** `VITE_API_BASE_URL` = the API origin, no `/v1` suffix.
- **Auth** `Authorization: Bearer <Supabase access token>`. No cookies. A 401 signs out.
- **CORS** exact origins from `DASHBOARD_ORIGINS`, only for `/v1/me` and `/v1/projects…`.
- **Errors** `{ error: { code, message, request_id } }`. Not owned or unknown id = 404. 429/503 may carry `Retry-After`.
- **Lists** `{ items, nextCursor }`, keyset `cursor` + `limit`. No totals, no free-text search.
- **Stored strings** (names, URLs, errors, event types) are untrusted: render as text.

## Real limits of the data

- No time series (no volume chart), no replay, no export, no provider connect/disconnect (we hold no customer credentials).
- Monitors are GET only; `intervalSeconds` ≥ 60; `run` answers 202 and the result appears in `checks`.
- "Connected" for a provider = at least one delivery received from it.
- `GET E/setup`: `pingSeenAt`, `firstTestEventAt`, `firstEventAt`. The setup page polls it.

## Telemetry ingestion (SDK, API key only)

`POST /v1/ping` and `POST /v1/ingest`. Use the SDK (`packages/sdk`). Not callable from the dashboard.

## Account and operations

- `DELETE /v1/me` → 202. Access ends at once (token and API keys stop working); data purge and removal of the sign-in record run in the core worker.
- `/internal/metrics`, `/internal/health` (503 when a worker stopped): operator bearer `METRICS_TOKEN`, absent when unset. Not for the dashboard.
- `/readyz`: database + migrations at head + oldest due job younger than `READY_MAX_JOB_LAG_MS`.

## Readiness

`GET E/readiness` = last stored results; `POST E/readiness` = recompute now. Each check is `pass`, `fail` or `unknown` (never read `unknown` as pass) and says what it cannot know. Test events are excluded.
