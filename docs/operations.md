# Operations (P1.10, P1.11)

All numbers are config (`.env.example`), defaults shown.

## Upkeep (core worker, every 5 min)
- **Retention:** telemetry, check history, finished/dead jobs, sent/failed mails 30 d; resolved incidents 90 d; open incidents and the audit log never. ≤5000 rows per delete, 200 ms pause, capped per run, resumes next run.
- **Deleted projects:** data removed in batches, then the project row.
- **Deleted accounts:** access ends at once (`DELETE /v1/me`). The row stays as an id only. The worker removes the sign-in record with the Supabase service-role key (this process only), retrying with backoff until it succeeds.
- **Stale mail:** pending > 1 h with a dead send job → `failed` (shown on the dashboard); with no job → queued again.
- **Delete rights:** role `worker_retention` (no login). `worker_core` switches into it only inside upkeep transactions.

## Health
- Each worker writes a heartbeat with counts about its own queue.
- `/readyz`: DB + migrations at head + oldest due job < 5 min old.
- `/internal/health` (503 when a heartbeat is older than 60 s): point an outside uptime check at it. `/internal/metrics`: ingest accepted/rejected (per API process), job lag/depth/dead, monitor lag, mail failures. Both need `METRICS_TOKEN`; absent without it.

## Readiness checks
Six checks over our own data for the last 7 days, test events excluded: `pass`, `fail` or `unknown`. Stored with a time; recomputed on demand and ~30 s after new webhooks.

## Deploy notes
- Migrations `1765361200000` (retention, health) and `1765361300000` (readiness) create the role `worker_retention`; the migration user needs `CREATEROLE`.
- Production requires `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` on the core worker.
