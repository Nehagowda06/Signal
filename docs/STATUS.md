# PROGRESS — source of truth (update after every milestone)

Rules: CLAUDE.md. Decisions: docs/adr/001-stack.md. Updated 2026-12-11. User merges; nothing deployed.

## Done
- **P1.6 undelivered alerts (branch `p1/alert-delivery-status`, not merged):** `GET /v1/projects/:projectId/alerts/undelivered`. Migration `1765361000000_alert_delivery_read.sql`, **not applied to Supabase**. No new dep.
- **P1.9b own audit read (branch `p1/project-rename`, not merged):** `GET /v1/me/audit-log` (keyset). Migration `1765360900000_audit_read.sql`: `SELECT` grant to `api` + policy actor = caller + index; log stays append-only. **Not applied to Supabase** (API `/readyz` fails there until it is). Down migration checked once by hand.
- **P1.9b project rename (branch `p1/project-rename`, not merged):** `PATCH /v1/projects/:projectId` `{ name }`, audited (`project.update`, no name stored). No migration (grant existed), no new dep.
- **P1.9b API_CONTRACT reconcile (merged, PR #3 of the new repo):** API_CONTRACT.md now maps each frontend call to the real route (source of truth: docs/openapi.json). Wiring blockers found: no Bearer token (auth adapter = stub), paths lack `/v1`, no CORS, error shape differs, integrations page shows a nonexistent endpoint. Backend gaps then: project rename (see above), audit read.
- **P1.9b monitor run-now (merged, PR #2 of the new repo):** `POST /v1/projects/:projectId/monitors/:monitorId/run` → 202. Only makes the monitor due; the monitor process fetches. Refused: disabled (400), last result younger than `MONITOR_MIN_INTERVAL_S` (429 + Retry-After), per-user monitor rate limit (429). Already due / in flight → no-op. No migration, no new dep.
- **P1.9b OpenAPI contract (merged, PR #1 of the new repo):** OpenAPI 3.1 from zod for every route except `/healthz` + `/readyz`. `pnpm openapi` writes docs/openapi.json + src/lib/api-types.d.ts. Tests fail when: committed files drift, a registered route is undocumented (or reverse), a real response stops matching its schema. Dev deps zod-openapi 6.0.3, openapi-typescript 7.13.0 (peer wants TS 5, repo on TS 6: output compiles). Not yet then: run-now (see above), audit read (migration), API_CONTRACT reconcile, frontend wiring.
- **Test + CI fixes (same branch):** (1) intermittent API failures = test harness opened a new pg pool per `poolAs` call → Postgres `too many clients`; now one pool per role (peak connections 64–95 → 18–25). (2) Windows: SDK build script + runtime test path, worker smoke tests spawn node directly (on Windows SIGTERM exit-0 not assertable). (3) Gitleaks: credential-shaped test literals now joined at runtime. History still holds the old literals (commit 45bba9a): a re-scan of that commit still fails.
- **P1.9a dashboard API, read side (merged: part of the initial release on main):** docs/dashboard-api.md. Overview, setup status, deliveries list/detail, incidents list/detail/acknowledge/resolve, fix guide + copy-fix-prompt endpoint, monitor check history. Keyset paging (microsecond cursor), shaped output, 404 for foreign ids, row-locked idempotent transitions. No migration, no new dep. Not yet: OpenAPI/client, API_CONTRACT reconcile, frontend wiring, monitor run-now, audit read (P1.9b).
- **P1.8 fix guidance (merged, PR #10):** docs/fix-guidance.md. 23 fix codes, verified-message classifier, static catalog, copy-fix-prompt per builder (injection-fenced), wired into alert emails. Seeds not built: SIG_MISSING_HEADER, SIG_MODE_MISMATCH, PROC_STEP_FAILED, CFG_* (see doc).
- **P1.7 API health monitor + safeFetch (merged, PR #8):** docs/monitor.md. Migration `1765360700000_monitors.sql` (monitors, monitor_checks, `monitor_down` kind, worker_monitor grants). safeFetch = only egress for customer URLs (SSRF rules, IP pinning, per-hop revalidation, caps). Separate monitor process (`apps/worker/src/monitor-main.ts`, role `worker_monitor`); core worker `monitor` queue turns state changes into incidents + alerts; CRUD API under `/v1/projects/:id/...monitors`. No new deps.
- P1.0 foundations, P1.1 identity (Supabase JWT), P1.2 tenancy + keys, P1.3 ingest + model + state, P1.4 SDK (`@signal-sdk/monitor`), P1.5 jobs + detectors + incidents, P1.6 alerts (PR #6) — **all merged to main**.
- P1.6 alerts (merged): **docs/alerts.md**. Migration `1765360600000_alerts.sql` (recipients, rules, decisions, cooldowns, outbox, suppressions, replay guard). Planner (`alert` queue) + sender (`mail` queue, breaker, caps) in apps/worker; recipients/rules/test-alert routes + public verify/mute links + signed bounce webhook in apps/api.
- **Email provider swap (merged, PR #7):** MVP sends via **Gmail SMTP** (Nodemailer 10.6.6, `smtp.gmail.com:587`, STARTTLS required, App Password). `EMAIL_PROVIDER=smtp` (default) | `resend` (kept, selectable). Alert/planner logic unchanged. New dep: `nodemailer` (MIT-0, zero deps, worker only). Details: docs/alerts.md "Email providers".
- P1.5 as built: docs/detectors.md. Leased job queue, detect/sweeper workers, incidents, `alert` jobs enqueued (no consumer until P1.6).

## Commits (main, first-parent)
- #1 P1/foundations · #2 react-router-dom 7.18.7 (audit) · #3 commit-trailer rule · #4 P1/sdk · #5 P1.5 jobs/detectors/incidents · #6 P1.6 alerts · #7 Gmail SMTP provider · #8 P1.7 monitor + safeFetch · #9 RLS policies for global tables (migration 9) · #10 P1.8 fix guidance.
- Commit rules: NO `Co-Authored-By`, `Claude-Session` or any AI attribution trailer; no Claude as author/committer/reference in commits or PR text. Git identity = repo owner. Enforced by `.githooks/commit-msg` (`git config core.hooksPath .githooks`) + CI `commit-trailers`. No force-push without explicit user GO.

## Tests (last full run, Windows 11 + Testcontainers, branch `p1/alert-delivery-status`)
- 1121 pass, 5 skipped: shared 424, sdk 68 (+4 runtime-matrix skipped: Node20/24/Deno/Bun not installed), db 169, api 214 (+1 opt-in live skipped), worker 246 (default parallelism). Lint + typecheck clean. Migration 8 zero→head, populated→head, down verified by the db migration tests.
- Gitleaks not run locally (not installed); CI green on `main` after PR #1.
- Worker timing flakes on a memory-starved Windows machine at default parallelism (fixed-deadline waits expire). `runner.test.ts` "lease lost" also had a race in the test itself (subscribed to `abort` without checking `signal.aborted`); fixed.
- P1.7 adds 429 tests vs the P1.6 run (shared +250, db +22, api +62, worker +95): SSRF corpus + assertion table + state machine + config; safeFetch vs local servers (rebinding flip, slow-drip, huge body, redirect-to-private, identity encoding); monitor repos, fencing, least-privilege; runner/scheduler double-run, kill mid-check, caps; API authz/tenant/mass-assignment/SSRF/quota/rate; real-binary monitor process.
- Known flaky (pre-existing, not P1.7): `apps/api/test/app.test.ts` "request id … replaces malformed" fails ~1 run in 100 when the random UUID contains the letters `bad`. Not touched (out of scope).
- Not exercised here: real DNS/TLS to the internet, egress firewall.

## Pending
- **P1.7 review points:** (1) `monitor_down` added to the `incidents_kind` + `alert_rules_kind` CHECKs (P1.5/P1.6 tables). (2) `worker_monitor` can read/update monitor rows across projects (claim is global); writes limited by column grants, lease + `config_version` fencing; check/job INSERT need project ctx; no access to incidents, alerts, recipients or other jobs. (3) `blocked_target` and `internal_error` are neutral: never alert, never move streaks. (4) Per-target-host cap is per-process (shared store deferred to deploy). (5) API validates the URL statically; DNS-based blocking happens at run time. (6) No gzip decoding: compressed body + assertions → `bad_json`. (7) SERVFAIL = `dns_fail` (customer); resolver timeout/refused = `dns_unavailable` (ours). (8) Deleting a monitor resolves its incident silently (no recovery mail). (9) Egress firewall, non-root, no cloud role = deploy-phase controls (not provable in this sandbox). (10) Diff >400 LOC (one milestone). (11) `monitor_down` fix text: P1.8 `MON_*` codes.
- **Supabase test project (applied 2026-12-10 on user OK):** migrations 1–9 (roles … ingest, jobs_incidents_p1_5, alerts_p1_6, monitors_p1_7, global_tables_rls_p1_8 = migration 9, applied on user OK; verified 3 policies, no public table has RLS without a policy). Verified: RLS forced on all tenant tables, Data API roles hold no grants. **Finding:** Supabase's `ensure_rls` trigger auto-enabled RLS (no policies = default deny) on the two global tables `email_suppressions`, `inbound_webhook_events` → bounce webhook insert + worker read would fail there (plain Postgres hid it; SMTP MVP unaffected). **Fixed by migration 9 `1765360800000_global_tables_rls.sql` (merged PR #9, applied to Supabase).** New db test fails any public table with RLS but no policy.
- **Needs from user before real mail (Gmail SMTP, no domain needed):** Google account with 2-Step Verification + an App Password; set on the worker (env only, never committed): `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` (= the Gmail address; Gmail rewrites other From addresses), `ALERT_TOKEN_SECRET` (≥32 random chars), `PUBLIC_API_URL`, `DASHBOARD_URL`; API needs `ALERT_TOKEN_SECRET`. Free Gmail ≈500 recipients/day: keep `ALERT_GLOBAL_DAILY_CAP` ≤ 100 (default). Without them nothing is mailed (mails wait queued; routes fail closed). Resend (opt-in): `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + verified domain + API `EMAIL_WEBHOOK_SECRET`.
- **SMTP limits (accepted for MVP):** no bounce/complaint feed (webhook route is Resend-only; recipients are verified before any alert, which limits bounces); no provider idempotency key → crash between server-accept and DB mark can duplicate one mail (mitigated by deterministic `Message-ID` = outbox id); no real-Gmail test run (needs credentials; tests use a local fake SMTP server).
- **P1.6 review points (merged):** (1) eslint exception: `fetch` allowed in `apps/worker/src/alerts/resend.ts` only (our configured URL, not customer input). (2) Verify token = HMAC(secret, id|nonce), DB stores the nonce not a hash (worker must re-derive it at send time). (3) `worker_core` gained read of `projects(id,name)`, `environments(id,project_id,kind)` (own project) and cross-project SELECT on `email_outbox` (no address/body) for the global cap. (4) Diff is large (>400 LOC; one milestone, expected). (5) Dashboard read of outbox/decisions, unmute endpoint = P1.9; outbox/inbound-event retention = P1.10. (6) Per-kind fix text: done in P1.8.
- **P1.5 open interpretations (confirm):** (1) auto-resolve only `failed` + `incomplete`; other kinds manual. (2) outbound `network`/`aborted` not detected (not in spec). (3) Stripe documents no webhook timeout → `slow` off for stripe, `incomplete` uses config default (Resend's 30 s is Svix's figure).
- Done jobs not deleted until P1.10 retention. Per-IP/per-key rate limits per-process (shared store deferred to deploy). GH Actions not SHA-pinned. SDK name `@signal-sdk/monitor` provisional (scope unverified, `private: true`, no publish workflow); `ingestUrl` has no default (backend host undecided).
- SDK runtimes: Vercel Edge/Node and Supabase Edge verified only via harness (web-standard vm, Deno + `EdgeRuntime.waitUntil` stub), not on the real platforms.

## Blockers
- None. Sandbox: `service postgresql start`; `export TEST_DATABASE_ADMIN_URL=<local superuser URL>` in every shell (throwaway PG only).

## Next step
- User: review `p1/project-rename`; OK to apply migration 10 to Supabase. Decision: frontend wiring scope + `@supabase/supabase-js` (new dep). Then P1.6 delivery-failure visibility, P1.8 codes, P1.10–P1.12, exit demo.

## Phase 1 audit (2026-12-11): NOT complete
Exit not met. No single scripted demo (signup → project → key → SDK success, failure, duplicate, invalid sig, incomplete → incidents + mail + dashboard data; monitor vs test server): covered only by separate tests. Open work per milestone below. Also smaller: no unmute route; monitor/recipient/key/project lists are quota-bounded, not keyset; setup status has no `ping_seen_at` (uses key last-used); account delete (P1.1).

## Backend milestones (done | partial | not)

| Milestone | Status |
|---|---|
| P1.0 Foundations | done (merged; CI green on `main`). No separate `migrator` role: whichever role runs migrations |
| P1.1 Identity | partial — JWT verify (JWKS, iss/aud/exp/scope), users map, audit_log, RLS, rate limit, GET /v1/me done + verified live on Supabase; JWT-on-ingest 401 tested (P1.3); account delete deferred to P1.10 |
| P1.2 Tenancy + keys | partial — built + tested; awaiting user OK; project purge deferred to P1.10 |
| P1.3 Ingest + model + state | done (merged; migration 5 applied to Supabase). Test gap: no randomized schema fuzz |
| P1.4 SDK | done (merged, PR #4) — built + tested (72 SDK tests, runtime matrix Node 20/22/24 + Deno + Bun + edge-like, e2e vs real API+DB); package name provisional |
| P1.5 Jobs + detectors + incidents | done (merged, PR #5) — migration applied to Supabase |
| P1.6 Alerts | partial — built (PR #6, Gmail SMTP PR #7; migration applied to Supabase). Missing: dashboard cannot show "alert not delivered". Real send needs Gmail App Password + secrets (see Pending) |
| P1.7 API health monitor + safeFetch | done (merged, PR #8) — migration applied to Supabase; egress firewall = deploy phase |
| P1.8 Fix guidance | partial — docs/fix-guidance.md. Missing seed codes: SIG_MISSING_HEADER, SIG_MODE_MISMATCH, PROC_STEP_FAILED, CFG_* |
| P1.9 Dashboard API + frontend wiring | partial — read side, incident actions, OpenAPI types, run-now, contract reconcile (merged), rename + own audit read (unmerged). Open: frontend wiring + setup flow + XSS render test (API_CONTRACT.md) |
| P1.10 Retention + self-health | not (no retention purge, stale-outbox sweeper, worker heartbeat, job-lag readiness, metrics) |
| P1.11 Readiness framework | not |
| P1.12 Early-gate smoke | not as separate CI jobs (tenant, concurrent-ingest and SSRF tests do run in `pnpm test`) |
| P2 Workflow A (Supabase) | not |
| P3 Workflow B (Vercel) | not |
| P4 Workflow C (custom) | not |

---

# Frontend implementation status

| Area | Frontend status | Backend status / integration contract |
|---|---|---|
| Public marketing pages and footer | Implemented; footer is public-site only | Static presentation metadata |
| Projects and workflow selection | Implemented | `GET/POST /projects`; server creates Test + Live atomically and authorizes tenant |
| Project preview persistence | Non-secret project metadata persists in browser preview storage | Replace with API when `VITE_USE_MOCK_DATA=false` |
| Shared onboarding shell | Implemented | Real routes + required frontend changes: `API_CONTRACT.md` |
| Workflow A: Supabase | Guided fields and setup guidance | Provider verification, Edge Function instrumentation and DB-write evidence not connected |
| Workflow B: Vercel | Guided fields and setup guidance | Deployment, CORS, OAuth and function checks not connected |
| Workflow C: Custom | Guided fields and setup guidance | Express/Fastify middleware, GitHub verification and response-shape evidence not connected |
| API keys | No fake/sample key displayed; one-time secret display path exists | Server-side generation/hash storage required; preview never generates keys |
| Test event | Preview explicitly reports not sent | Ingestion endpoint must confirm durable acceptance |
| Readiness | Pass/fail/unknown UI; preview remains unknown | Evidence-producing checks required; no readiness score |
| Settings | Project-scoped, blank-by-default settings; preview values persist locally | Adapter calls routes that do not exist: map in `API_CONTRACT.md` |
| Dashboard data | Data-source boundary; fixtures only in preview mode | Backend built; wire adapters per `API_CONTRACT.md` |

This status describes frontend integration readiness only. It is not a claim that any workflow is operational or production-ready.
