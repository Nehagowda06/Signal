# P1 — SHARED CORE

Goal: spine all workflows reuse. P2–P4 = adapters + rules on top. Core flaw found later → stop, ask. No core redesign by stealth.
1 milestone = 1 branch = 1 PR. Order fixed. Exit must pass before next. Update docs/STATUS.md.
Numbers below = DEFAULT. All in config. User confirm in ADR 001 limits table.

## WORDS
project = customer app. environment = test|live, 2 per project, auto-created.
delivery = one run of customer handler = one provider HTTP hit. delivery_id = client UUID.
event = provider event (provider + event_id). 1 event → N deliveries.
retry = new delivery after earlier delivery of same event NOT processed (failed|incomplete). Normal. Info only.
duplicate = new delivery after earlier one processed, or overlapping in time.
double_processed = ≥2 deliveries outcome=processed, same verified event. BAD → incident. outcome=skipped_duplicate = handler dedupe works = GOOD.
step = named unit inside handler (`ctx.step`). incident = deduped problem: open → acknowledged → resolved.
synthetic = test record from `sendTestEvent()`. Excluded from detectors, alerts, readiness, stats.

## P1.0 FOUNDATIONS
- Scaffold per LAYOUT. tsconfig strict + noUncheckedIndexedAccess + exactOptionalPropertyTypes.
- ESLint: no-floating-promises, no-misused-promises, no-explicit-any, no-empty, eqeqeq, no-eval, no-new-func, no-restricted-imports/globals (http clients + fetch only in packages/sdk + safeFetch).
- Config: zod schema, boot validate, fail fast. `.env.example` names only. APP_ENV enum. No secret default. Test-only flags (ALLOW_PRIVATE_TARGETS etc) → boot REFUSE if APP_ENV=production.
- assertSafeDb() in dev/test/migrate scripts. Test harness: Postgres container, per-suite DB, fake clock, fake email sink.
- Migration tool + CI: zero→head, populated fixture→head. Roles migration: api, worker_core, worker_monitor, migrator. Narrow grants. App roles never table owner.
- pino + redact paths (authorization, cookie, x-api-key, *.password, *.token, *.secret, body). Request id. AppError {code, httpStatus, retryable, safeMessage}. TransientError | PermanentError.
- /healthz (process). /readyz (DB ok + migration at head).
- CI: lint, typecheck, test, migration test, gitleaks, dep audit.
Exit: CI green on empty app. ADR 001. STATUS.md. CMD line filled.

## P1.1 IDENTITY (Supabase Auth — ADR 001; replaces own-auth design)
- Supabase Auth owns: signup, verify email, login, logout, reset, password rules, sessions, throttle. We build NONE of it. No password hash, session table, email_token table.
- Backend verifies Supabase access JWT: JWKS fetch (cached, bounded TTL, timeout), check sig + alg allowlist + iss + aud + exp/nbf (clock skew config). `sub` = identity. Never trust unverified claims. Service-role key = server env only, never frontend, never needed on request path.
- Tables: users (id = Supabase `sub` uuid, email copy, created_at; upsert on first verified request, atomic ON CONFLICT), audit_log (append-only, no FK to users; actions in packages/shared AUDIT_ACTIONS: first_seen now, key create/revoke, recipient change, setting change, project delete later).
- Token scope: role=authenticated, not is_anonymous, sub uuid, alg ES256/RS256 only, iss/aud/exp/nbf checked. Supabase project MUST have "Confirm email" on (JWT carries no confirmation claim). Alert recipients get their own verification (P1.6, I10).
- Dashboard API authn = Bearer JWT only. Ingest authn = API key only. JWT on ingest → 401. API key on dashboard → 401. (Cookie sessions/CSRF N/A while token in Authorization header; revisit if cookie used.)
- Delete account: DEFERRED to P1.2/P1.10 (needs projects + purge worker + service-role key in worker_core only).
- RLS keyed on `SET LOCAL app.user_id` set from verified `sub` (not Supabase `auth.uid()`), so isolation holds on any Postgres.
- Rate limit (our side): in-process fixed window per IP (before verify, counts failures) + per user. Per-process → limit × instances; shared store = deploy-phase decision. Auth endpoints throttled by Supabase.
Tests: forged/expired/wrong-aud/wrong-iss/alg=none/alg-confusion JWT rejected; JWKS down → 503 not allow; JWT on ingest 401; key on dashboard 401; concurrent first-login upsert → 1 row; audit rows; unverified-email limits.

## P1.2 TENANCY + KEYS
- projects (owner_id → users). environments (test, live; settings per env). api_keys. Composite FK (environment_id, project_id).
- ONE choke point: assertProjectAccess(userId, projectId). Every dashboard route call it. Route table declares authz; CI fail if route lacks it.
- RLS (if approved): policies keyed on `SET LOCAL` per tx (dashboard: user id; ingest: project id). Worker roles: cross-tenant but narrow table grants + explicit policies. No view/matview over tenant tables unless `security_invoker`. FORCE RLS or non-owner role.
- Key lifecycle: create (shown once) · list (prefix, label, coarse last_used) · revoke (instant) · rotate (new, then revoke old; ≤2 active per env; lock env row to count). last_used write throttled (≤1/key/min).
- Key format `<slug>_<test|live>_<32 random bytes base64url>`. Lookup by SHA-256. Unknown/revoked key → identical 401 body, similar timing. No auth cache until measured; if added TTL ≤30s, document revoke lag.
- Quotas (config): projects/user, keys/env.
- Project delete: revoke keys now, purge async in batches, audit.
Tests: IDOR on every `:id` route; mass-assignment (project_id/owner/env in body ignored); key shown once; revoked key dead immediately; concurrent create at limit never >2; RLS blocks cross-tenant even if app layer buggy (test by bypassing repo).

## P1.3 INGEST + MODEL + STATE
FIRST: write docs/event-state.md (≤1 page): fields, record kinds, merge rules, derived state, retry/duplicate/double_processed defs, transition table. STOP, user OK, THEN migration. Consequential.
- `POST /v1/ingest` (batch). `POST /v1/ping` (auth check → `{ok, environment}` only). Bearer key. JSON only. Caps (config): body 64 KB, batch 25, strings per field.
- Responses: 202 per-record result by index (after commit) · 400 malformed · 401 key · 413 size · 422 record schema · 429 rate/quota + Retry-After · 503 shed + Retry-After. Never echo input.
- Records = patches to one delivery row, any subset of fields: start (provider, delivery_id, started_at) · verified (signature, event meta) · finish (outcome, steps, duration, error, status returned) · reject (invalid sig; no event id) · call (outbound) · sdk_health (dropped, retried, last_error_code). finish MUST be self-sufficient (identity + outcome) → works if start lost, or arrives first.
- Allowlist fields: delivery_id, provider (enum | custom:<slug>), event_id (verified only), event_type `^[a-z0-9_.:\-]{1,100}$`, livemode (nullable), object_type, object_id (opaque `[A-Za-z0-9_\-:.]{1,64}`), signature (valid|invalid|not_checked), outcome (processed|failed|skipped_duplicate), http_status_returned, error {code, class, message sanitized ≤500}, steps[] {name, ok, ms, rows?, code?} ≤20, duration_ms, sdk {version, runtime}, release, deploy_env (production|preview|development|unknown), synthetic.
- Merge: identity fields first-write-wins. outcome monotonic (finish beats start). Re-apply same patch = no-op. Event row upsert when identity known. Counters only on first delivery-row insert.
- 1 tx: upsert delivery + event + counters + enqueue `detect` job. Fault-inject each step.
- Cardinality cap: distinct (provider,event_type) per project ≤200 → overflow `__other`. Counted, visible.
- Quotas: events/day/project. Over → 429 `quota_exceeded`. Dashboard banner.
- Indexes (from query patterns): history (environment_id, received_at desc) · failed-only partial · event unique (environment_id, provider, event_id, trust) · delivery unique (environment_id, delivery_id) · sweeper partial `WHERE finished_at IS NULL`.
Tests: N=50 parallel same event → 1 event row, correct counters, 0 500s; same delivery_id retry → no-op; permutations of record order → same state (property); forged event_id (invalid sig) can't touch real event; livemode≠env → flag; unknown fields stripped; oversize; kill DB mid-request → no 202; schema fuzz.

## P1.4 SDK (packages/sdk)
- ESM + types. ZERO deps. Size budget (config, ~15 KB min+gzip). No eval. Shared redact bundled at build.
- Shape (indicative; keep invariants):
  `createMonitor({apiKey, ingestUrl?, release?, deployEnv?, waitUntil?, getEnv?, delivery?, timeouts?})`
  `monitor.webhook({provider}, async (ctx, req) => {...})` · `ctx.verify(() => customerVerifier())` · `ctx.step(name, fn)` · `ctx.skippedDuplicate()` · `ctx.meta({...})` · `ctx.fetch(label, url, init, opts)` · `monitor.ping()` · `monitor.sendTestEvent()` · `monitor.flush()`
- `ctx.verify`: runs CUSTOMER closure. success → signature=valid + event meta from returned event → send `verified` patch. throw → signature=invalid, reject record (sanitized reason), rethrow SAME error. SDK never hold signing secret. Never read request body.
- No verify call at all → signature=not_checked → security finding.
- Delivery modes: `waitUntil` (injected; auto-detect `globalThis.EdgeRuntime?.waitUntil` for Supabase) | `await` (bounded flush before return) | `background`. Default: waitUntil if present else await-bounded. Overhead budget on hot path: p95 ≤5 ms excl. bounded flush.
- `ctx.step`: record ok/fail + ms, rethrow original. Throw non-Error (string/object) → handle.
- `ctx.fetch`: record method, HOST ONLY (never path/query), status, ms, timeout_set (signal present or timeoutMs applied), outcome (ok|http_error|timeout|network|aborted), content-type class, size. Default timeout injection = opt-in (SDK must not change host behavior). Always report timeout_set.
- Buffer: bounded (count+bytes). Overflow → drop oldest + counter → sdk_health. Retry network/5xx/429 only, bounded, backoff+jitter, honor Retry-After. 4xx → drop + counter, no retry. Max in-flight cap. Single warn log per failure class, rate-limited.
- Browser guard: `document` exists → disable, warn once "key is server secret".
- Opt-in `captureUnhandled`: documented side effect.
- IDs: crypto.randomUUID, fallback getRandomValues.
- Single-file build (no imports) for paste-in where builder can't add deps. Docs pin exact version.
Tests: runtime matrix Node (LTS + prev), Deno, edge-like (only web globals; fail if Node global touched). Contract test vs local ingest stub. Faults: server down, slow (timeout), 429+Retry-After, 5xx flap, malformed reply, buffer overflow, flush on shutdown, handler throws (original error identity preserved), SDK internal bug injected (host unaffected), circular/BigInt/huge strings, rejection after response, double-wrapped handler. Perf microbench.

## P1.5 JOBS + DETECTORS + INCIDENTS
- jobs table: queue, payload (ids only), run_after, attempts, max_attempts, leased_until/by, status, last_error (sanitized), dedupe_key, dead_at. Claim batch SKIP LOCKED. Lease + extend for long job. Backoff full jitter. Dead-letter. Concurrency cap per queue. Graceful shutdown (stop claim, finish in-flight, release). Internal CLI: list dead, replay one.
- Detector = pure deterministic fn(delivery|event|context) → findings. Table-driven tests.
- Detectors: failed · signature_invalid (reject records) · unverified (not_checked; security finding, high) · double_processed · incomplete (sweeper; deadline config per provider + grace; lower confidence if sdk_health shows drops) · slow (≥ ratio × provider timeout; provider timeouts = config table, verify in provider docs, never guess) · env_mismatch (livemode vs key env) · outbound (no_timeout, timeout, http_error, slow).
- Incident upsert: partial unique `(environment_id, kind, subject_key) WHERE status IN (open, acknowledged)`. Occurrence count, first/last seen, severity. Auto-resolve when every event that opened it later reaches processed (order-independent). Manual ack/resolve. Recur after resolved → new incident, `previous_incident_id`.
- Incident transition enqueue alert job in SAME tx.
Tests: concurrent detectors same finding → 1 incident; crash mid-job → rerun safe; sweeper idempotent; auto-resolve order-independent; synthetic ignored.

## P1.6 ALERTS
- Recipients: add → verification email → verified. Remove. One-click mute via signed token (no login). Cap per project. Provider bounce/complaint webhook (OUR inbound → full webhook rules) → suppress recipient.
- Rules per env per kind. Defaults: live ON (failed, incomplete, double_processed, signature_invalid, unverified, monitor_down, env_mismatch); test OFF. Cooldown default 60 min per incident. Open alert immediate. Recovery alert on resolve. No reminders in MVP.
- email_outbox: dedupe_key unique, status, attempts, run_after. Send worker. Transient → backoff retry. Permanent → failed + dashboard shows "alert not delivered". Global + per-project send cap. Circuit breaker on provider outage (queue, not lose). At-least-once; dedupe key; never storm.
- Template: plain text + minimal HTML. Fixed subject. Body: what happened (plain English), evidence, recommended action, env badge, dashboard link. Untrusted text escaped. No payload.
- "Send test alert" button (rate-limited).
Tests: cooldown under concurrency; recovery exactly once; unverified recipient never mailed; header injection attempt; bounce suppress; provider outage → queued; internal_error → no customer alert; 100 concurrent failures → bounded mail.

## P1.7 API HEALTH MONITOR + safeFetch
- Monitor CRUD (quota per project). GET only. Fields: url, interval (min 60s), timeout (≤10s default, cap 30s), expected status (set/range), latency threshold (opt), assertions ≤10.
- Assertion = {path (dotted + [index], depth ≤8), op: eq|neq|exists|absent|gt|gte|lt|lte|contains|type, value scalar ≤256}. Own resolver. No regex (ReDoS). No eval. No external JSONPath lib.
- URL validate at create AND every run (DNS change).
- Scheduler: claim due (`next_run_at<=now`, SKIP LOCKED, lease). Set `next_run_at = now + interval ± 10% jitter` at claim → missed runs skipped, no catch-up burst. Global concurrency cap + per-target-host cap ACROSS projects (we must not be a DDoS reflector). Min interval enforced.
- Result classes: pass | fail | blocked_target | internal_error. State: unknown → up/down by consecutive counts (default fail 2, recover 2). Check row + state change + detect enqueue in 1 tx.
- Store: status, ms, class, error_code, assertion results (small), bytes. NOT body. Failed-assertion actual value ≤200 chars, escaped, marked untrusted.
- No customer headers, no secrets stored in MVP.
### safeFetch (single egress)
1 Parse WHATWG URL. http/https only. No userinfo. Port ∈ {80,443} (config). Parser normalizes numeric IPv4; validate AFTER parse.
2 Host deny: localhost, *.localhost, *.local, *.internal, *.localdomain, trailing-dot variants, metadata names.
3 Resolve A+AAAA, own timeout, cap address count. ALL must be public else `blocked_target`.
4 Connect to validated IP ONLY (pin; TLS servername + Host = original). No 2nd resolution (rebinding).
5 Redirects manual, max 3. Each hop = steps 1–4. No https→http.
6 Timeouts: DNS, connect, TLS, first byte, total deadline.
7 `Accept-Encoding: identity`. Stream read, cap 256 KB on DECODED bytes. Abort at cap → `too_large`.
8 Fixed headers: UA `<slug>-monitor/<ver> (+<abuse-url>)`, Accept json. No cookies/auth.
9 Output coarse codes only: blocked_target, dns_fail, connect_fail, tls_fail, timeout, too_large, too_many_redirects, bad_json. Never leak resolver/internal text. All blocked reasons → same code, similar latency (no oracle).
10 Runs only in worker_monitor. Egress firewall denies private+metadata at network layer. No cloud IAM role. Non-root. No secrets besides own DB role URL.
Blocked IPv4: 0/8, 10/8, 100.64/10, 127/8, 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24, 192.88.99/24, 192.168/16, 198.18/15, 198.51.100/24, 203.0.113/24, 224/4, 240/4.
Blocked IPv6: ::/128, ::1/128, ::ffff:0:0/96 (unwrap → check v4), 64:ff9b::/96 + 64:ff9b:1::/48 (unwrap/block), 100::/64, 2001::/23, 2001:db8::/32, 2002::/16 (unwrap/block), fc00::/7, fe80::/10, fec0::/10, ff00::/8. Prefer allow-only global unicast 2000::/3 minus specials.
Tests: SSRF corpus (fast CI version; full in gate). Assertion table tests. Scheduler double-run → once. Worker kill mid-check → lease expiry → single re-run. Resolver down → internal_error, NO customer alert. Slow-drip, huge body, gzip bomb, redirect to private, DNS rebinding (test resolver flips). Test-only private-target override impossible in prod (boot check).

## P1.8 FIX GUIDANCE
- Error code taxonomy in packages/shared: SIG_*, PROC_*, DUP_*, ENV_*, NET_*, MON_*, CFG_*.
- Hint catalog: static versioned module. Per kind/code: title, plain English, likely causes[], evidence fields, steps[], builder notes. Deterministic. No LLM in MVP.
- Classifier: sanitized message patterns → code. Fixtures from real provider lib messages (verify current). Unknown → generic hint. Never guess.
- Seed codes: SIG_INVALID, SIG_MISSING_HEADER, SIG_TIMESTAMP_TOLERANCE, SIG_BODY_NOT_RAW (SIG_MODE_MISMATCH dropped, ADR 003 D2) · PROC_UNHANDLED, PROC_STEP_FAILED, PROC_INCOMPLETE, PROC_SLOW · DUP_DOUBLE_PROCESSED · ENV_MODE_MISMATCH · NET_NO_TIMEOUT, NET_TIMEOUT, NET_HTTP_ERROR · MON_DOWN_STATUS, MON_SLOW, MON_ASSERT_FAIL, MON_DNS, MON_TLS, MON_BLOCKED.
- Copy-fix-prompt per builder (Lovable, Bolt, v0, Cursor, Claude Code, Replit). Template: what broke (code, provider, event type, step, env) + evidence (sanitized, fenced) + ask ("find root cause; minimal fix; keep signature verification + idempotency; no unrelated change; no secrets in code"). Fence w/ random delimiter. Length cap. Strip control + code fences. Label untrusted.
- Evidence vs Hypothesis label on every hint.
Tests: snapshot per builder; injection corpus ("ignore previous instructions", fake fences, delimiter collision, bidi, huge text); no secret in output (canary).

## P1.9 DASHBOARD API + FRONTEND WIRING
- Endpoints (indicative; shape may change): auth/* · me · projects CRUD · environments · keys (list/create/revoke/rotate) · setup/status (ping_seen_at, first_event_at, sdk_health; poll, bounded) · overview (24h/7d by env, open incidents, unhealthy monitors, SDK drops, quota) · events (list filters provider/type/status/signature/flags; detail: deliveries timeline, steps, sanitized error, hint, fix prompt) · incidents (list/get/ack/resolve) · monitors (CRUD, history, run-now rate-limited via safeFetch) · recipients · alert settings · own audit read.
- All lists: project-scoped, `environment` param required, keyset, max page, indexed filters, no N+1, shaped output (no internal fields).
- OpenAPI emitted. Client generated. Wire frontend minimal. States: loading, empty, error, quota banner. Existing components only. List each UI deviation in PR.
- Setup flow: builder picker (static content) → install prompt/snippet → `ping` → `sendTestEvent` → "first event received".
Tests: authz matrix auto-generated from route table × {anon, other user, owner}. XSS: stored script/HTML strings render inert. Pagination stable under inserts.

## P1.10 RETENTION + SELF-HEALTH
- Retention (30d default config) batched delete (≤5k rows, pause), indexed time col, resumable, idempotent. Separate config for incidents. Cleanup expired tokens/sessions/outbox.
- Sweepers: incomplete deliveries, stale leases, stale outbox.
- Self-health: worker heartbeat table. /readyz includes migration head + job lag cap. Internal metrics: ingest accepted/rejected by code, job lag/depth/dead, scheduler lag, email failures. Protected endpoint. Dead-man check on scheduler heartbeat age.
Tests: window respected; no long lock under load; resumable after kill.

## P1.11 READINESS FRAMEWORK
- Check = {id, title, severity, evaluate(ctx) → pass|fail|unknown + evidence + hint}. unknown ≠ pass. Each check states what it CANNOT know.
- P1 checks (from our data only): receiving data (ping + events recent) · signature verified (no invalid/unverified recent) · mode consistent (no env_mismatch) · outbound timeouts set · handler outcomes reported · no incomplete.
- Stored results + timestamp. Run on demand + after relevant events.

## P1.12 EARLY-GATE SMOKE
CI jobs: tenant-isolation mini suite · concurrent duplicate ingest · SSRF corpus. Full proof = docs/preprod-gate.md.

## P1 EXIT
Scripted demo (CI): signup → project → key → sample handler via SDK: success, failure, duplicate, invalid sig, incomplete → incidents + alert mail (sink) + dashboard data. Monitor vs test server. All tests green. STATUS.md truthful. Open issues listed.

## NEXT (do not build)
missing-webhook detection · retry storm · configurable thresholds UI · weekly summary email · incident timeline · event replay guidance · demo/seed data.
