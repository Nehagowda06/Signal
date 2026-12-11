# Dashboard API (P1.9a: read side + incident actions)

Scope of this slice: the data the dashboard lists and detail-views, plus acknowledge/resolve. **No migration, no new dependency.**
Not in this slice (P1.9b): OpenAPI emission + generated client, `API_CONTRACT.md` reconcile, frontend wiring, monitor run-now (contract reconcile + run-now since built),
audit-log read (since built).

Auth for every route below: Supabase JWT + project ownership (`authz: 'dashboard:project'`, choke point in `authz.ts`). The repo
re-checks that the child row belongs to **that** project (a user who owns two projects cannot read B's data through A's URL).
Unknown / not owned / malformed id or env → **404 `not_found`**, never 403, never an empty list that would confirm a project exists.
All routes share the existing per-IP + per-user rate limit (acknowledge/resolve are idempotent and covered by it; no extra limiter).

| Route | Purpose |
|---|---|
| `GET  /v1/projects/:projectId/environments/:env/overview` | 24h/7d delivery counts, open incidents by severity, down monitors, SDK drops, today's usage + quota limit |
| `GET  …/environments/:env/setup` | Wizard progress: active keys, key last used, first test event, first/last real event, SDK instances/version/runtime |
| `GET  …/environments/:env/deliveries` | Handler runs, newest first. Filters: `provider`, `eventType`, `outcome` (`failed\|processed\|skipped_duplicate\|in_progress`), `signature`, `synthetic`, `conflict`, `envMismatch` |
| `GET  …/environments/:env/deliveries/:deliveryId` | Detail: steps, outbound calls, related deliveries of the same **trusted** event, linked incidents |
| `GET  …/environments/:env/incidents` | Newest activity first. Filters: `status` (`open\|acknowledged\|resolved\|active`), `kind` |
| `GET  /v1/projects/:projectId/incidents/:incidentId` | Incident + full fix guide + evidence links |
| `GET  …/incidents/:incidentId/fix-prompt?builder=` | Copy-fix-prompt for one of the 6 builders (built per request, `no-store`) |
| `POST …/incidents/:incidentId/acknowledge` · `…/resolve` | State change, idempotent, audited (`incident.acknowledge`, `incident.resolve`) |
| `GET  /v1/projects/:projectId/monitors/:monitorId/checks` | Monitor history, newest first |
| `POST /v1/projects/:projectId/monitors/:monitorId/run` | Run now (202, async): see docs/monitor.md |
| `PATCH /v1/projects/:projectId` | Rename `{ name }`, audited (`project.update`) |
| `GET  /v1/me/audit-log` | Caller's OWN actions, newest first, keyset (`id`). JWT only, no project in the path: filtered by actor + RLS |

Resource naming: the list/detail resource is **deliveries** (one row per handler run, incl. rejected ones), not "events": an invalid
-signature delivery carries an untrusted event id and must not look like a verified event (I5). The id in the URL is the SDK
`deliveryId` (unique per environment). The frontend's "events" map onto this: API_CONTRACT.md.

## Contract
Zod → docs/openapi.json → src/lib/api-types.d.ts (`pnpm openapi`). Both generated. Covers every route (all route files), not only the ones below; `/healthz` + `/readyz` excluded.

## Paging
Keyset only, `limit` 1–100 (default 25), `cursor` opaque (`nextCursor` null on the last page). Sort = server receive time DESC, id DESC (I13).
The cursor carries the DB's own **microsecond** timestamp text (a JS Date would round and skip/repeat rows that share a millisecond).
Cursor is re-validated on every request (exact shape, real date, uuid); bad cursor / unknown query param / bad filter → 400 `invalid_request`.
New rows sort ahead of any cursor, so paging is stable under inserts. Incidents sort by **last activity**: an incident that recurs
mid-walk moves to the top (it is seen on refresh, not on later pages).

## Output rules (what the tests pin)
- Shaped views: no `project_id`/`environment_id`, no raw `last_evidence` (the guide's allowlisted, scrubbed fields only), no lease/internal columns.
- Stored strings are untrusted: re-scrubbed on the way out (control/bidi stripped, secret shapes redacted, length-capped); `steps`/assertions
  re-projected to known keys (malformed entries dropped, never stringified); non-primitive evidence never reaches the guide.
- The API only returns `application/json`; rendering as text is the frontend's job (no `dangerouslySetInnerHTML`).
- Delivery "hint": detail lists the incidents the delivery is evidence of; the guide lives on the incident (it is the thing the detectors
  actually concluded). A delivery with no incident shows no hint: we do not claim what the data lack (I11).
- Fix prompt: evidence only inside ONE random-fenced, labeled "untrusted data" block (I12; unit-tested in P1.8, re-checked over HTTP).
- `related` deliveries are returned only when the delivery itself has a valid signature, and only valid siblings (I5).

## Concurrency
`acknowledge`/`resolve` lock the incident row (`FOR UPDATE`) before reading its status: concurrent clicks, or a click racing an
auto-resolve, change state once, write **one** audit row and enqueue **one** recovery alert job (I10). Test: 6 parallel resolves → 1 job.

## EXPLAIN (80k deliveries, 10k incidents, 2 environments; local PG16)
- deliveries list (plain, rare filter, deep cursor + provider filter): `Index Scan using deliveries_recent` + incremental sort, ≤0.2 ms.
- incidents active list: `Index Scan using incidents_env_recent`, 0.1 ms. Monitor history: `monitor_checks_history` (by design).
- overview 7d counts: seq scan when the whole table is inside the window (11 ms / 40k rows); bounded by quota × 7 days.
- setup `min(first_received_at) WHERE synthetic`: no index on `synthetic` → scans the environment's rows (8 ms / 80k). Wizard-only polling.
  If it ever matters: partial index `deliveries (environment_id, first_received_at) WHERE synthetic` (migration → needs OK).

## Known limits / open
- Filtered delivery lists filter on the `deliveries_recent` scan (a very rare filter reads more rows before filling a page); bounded by
  the per-day quota × retention (P1.10).
- `keyLastUsedAt` is written by authenticated key calls at most once a minute per key (existing throttle).
- Overview windows are relative to server time; `sdk.dropped/retried` are cumulative per SDK process (merged by GREATEST), summed over
  instances that reported in the last 24h: label them as such in the UI.
