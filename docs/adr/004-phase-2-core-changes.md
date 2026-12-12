# ADR 004 — Phase 02 core changes (2026-12-11) — Status: ACCEPTED (user 2026-12-11)
Phase 02 doc: "Core change needed → STOP". All expand-only (nothing dropped or retyped), one migration per milestone, each with tenant keys + RLS.
| Change | For | Detail |
|---|---|---|
| incident kinds `payment_not_applied`, `env_var_missing`, `email_status_not_applied` | P2.4, 2.5, 2.7 | widen CHECK on `incidents` + `alert_rules`; alert defaults, fix codes, OpenAPI enums |
| new table: expected-step rules (per environment) | P2.4 | provider, event_type, steps, any_of, enabled; off until user or quickstart enables |
| new ingest record `config` + table `config_reports` | P2.5 | env var NAMES only, bounded, latest per environment; server ships before SDK |
| `monitors.kind` column (`http` default, `endpoint_probe`) | P2.6 | same safeFetch path, different classification |
| optional event fields `provider_created_at`, `api_version` | P2.2 | allowlisted; never used for ordering (I13) |
| `object_id` limit 64 → 100 (user OK 2026-12-11) | P2.2 | Checkout Session ids reach 66 chars; input checks only, no migration |
| P2.4 details (user OK 2026-12-12) | P2.4 | rules switch on automatically (worker adds an `auto` row when a starter step name is first seen) or by user; five starter step names; API first, UI section next; `expected_step_rules` per environment, worker_core may SELECT + INSERT only; docs/expected-steps.md |
| P2.5 details (user OK 2026-12-12) | P2.5 | `edge({provider}, (request, ctx) => Response)` = Request-first form of `webhook()` (no new record); `config_reports` keyed (environment, variable NAME) with latest-by-server-time state, ≤ 200 names per environment; one `env_var_missing` incident per name; new job queue `config`; worker_core SELECT only; docs/edge-and-env.md |
| P2.6 details (user OK 2026-12-12) | P2.6 | diagnosis only, API now (UI next). `monitors.kind` is set at insert, never updated (no column grant). The probe is a monitor row: one per environment (partial unique index), expects any status 100-599, threshold 1, interval at least 1 h, excluded from monitor list, quota, overview counts and incident sync (`loadMonitorFacts` returns nothing for it). Diagnosis computed per request, nothing stored |
| P2.7 details (user OK 2026-12-12: phase order) | P2.7 | kind `email_status_not_applied` listed above; migration `1765361800000_email_status_kind` widens two CHECKs only. Provider picks the kind for a missed step rule (no rule column). Starter step `email_status_update` for resend `email.delivered` / `email.bounced`. SDK helper `resendEvent(svixId, verified)` (identity only). docs/resend.md |
Unchanged: auth, tenant model, safeFetch. DB result codes (P2.3) fit the existing step `code` field: no schema change.
