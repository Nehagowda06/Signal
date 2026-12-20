# 006 — Route (request) telemetry storage (P3.1, P4.2, P4.3)

Decision: keep COUNTS, not requests. Ingest adds each request to a 5-minute bucket per (environment, deployment, route, method).
- `route_stats`: totals by status class, sign-in failures, near-timeout, never-finished, latency histogram → p95 is an upper bound.
- `request_seen`: request id + route only, for replay safety and the never-finished sweep. Kept 2 days. No status, path or body.
- `route_shapes`: response key names and types (never values), one row per family per status class.
Caps: 100 routes per environment (more → `__other`), 100 000 requests per environment per day (over → dropped and counted, webhooks unaffected).
Rejected: one row per request (= log store, out of scope, grows without bound). Client-side pre-aggregation (serverless has no process to hold it).
Cost: two writes per request on Postgres. No per-request drill-down. Revisit if ingest load grows.
