# CLAUDE.md

Style: caveman. Few word. No filler. Drop articles. Fragments ok. Symbols ok (→ = ≠ & +). Code, ids, errors = exact.
Bind this file AND your replies. Obey literal. Rule conflict or unclear → stop, ask.

## WHAT
Reliability monitor for AI-built SaaS (Lovable, Bolt, v0, Cursor, Claude Code, Replit). Apps work in demo, fail quiet in prod.
Catch: Stripe paid, sub not upgraded. Webhook arrive, DB not update. Edge fn silent fail. Payment processed twice. Sig verify fail. Email "delivered", app never update. 3rd-party API odd reply. Preview ok, prod dead (env vars, prod URLs, CORS, OAuth redirect, timeouts, auth after deploy).
Two monitors:
1 Webhook: SDK inside customer handler report what happen INSIDE app, not just provider delivery. = differentiator.
2 API health: our scheduler GET customer public URL → status, latency, JSON assertions.
Flow: sign up → project → env (test|live) → API key → SDK / monitor config → ingest → store → detect → incident → email + dashboard + plain-English fix + copy-fix-prompt.
Out of scope, say no: general observability, log/trace store, SMS/PagerDuty, teams/roles, full payload storage, custom dashboards, storing customer secrets.
Product name/slug unknown. Ask first session. Never hardcode. Config const.

## PHASES (strict order)
P1 shared core → docs/phases/phase-1-shared-core.md
P2 workflow A: Lovable/Bolt/Claude Code + Supabase + Stripe/Resend → docs/phases/phase-2-workflow-a-supabase.md
P3 workflow B: v0 + Vercel + Stripe → docs/phases/phase-3-workflow-b-vercel.md
P4 workflow C: Cursor/Claude Code/Replit + Node/Postgres/Firebase + GitHub/3rd-party API → docs/phases/phase-4-workflow-c-custom.md
GATE pre-prod → docs/preprod-gate.md. Read ONLY when user says gate.
- Read current phase doc only. No code for later phase. No stub in prod path.
- Phase done = all milestones done + tests green + user OK. Truth = docs/STATUS.md (done|partial|not). Update on change. End of session: 1-3 lines (done, next, blockers).
- Tenant isolation, idempotency+concurrency, SSRF safety = built in from P1 line 1. Gate only PROVES. Not bolt-on.
- Items tagged NEXT in phase docs: do not build until user promotes.

## FIRST SESSION (once)
1 Find existing frontend dir. Record: FRONTEND_DIR=? . Do not move. Do not restyle.
2 Ask user, ONE message: product name+slug (npm scope, key prefix, email sender), confirm STACK, DB host, deploy target, email provider, RLS 2nd layer yes/no, auth own (email+password) vs managed.
3 Write docs/adr/001-stack.md (≤15 lines) incl. limits table. Create docs/STATUS.md from phase milestones.
4 After scaffold fill CMD line.

## STACK (DEFAULT. user confirm. change = new ADR)
TypeScript strict. Node LTS. pnpm workspaces. API: Fastify + zod. DB: PostgreSQL, SQL migrations, parameterized queries only. Jobs: Postgres queue (FOR UPDATE SKIP LOCKED). No Redis unless user OK. Email: EmailSender interface. Test: vitest + real Postgres container. Log: pino + redaction. ESLint strict.
SDK: ZERO runtime deps. Web-standard APIs only (fetch, AbortController, crypto.subtle, URL, TextEncoder). No Buffer/process/fs/node:*. Must run: Node, Deno (Supabase Edge Fn), Vercel Node + Edge. Server-side only.

## LAYOUT
apps/api (ingest + dashboard API) · apps/worker (core: detectors, alerts, sweepers, retention | monitor: scheduler + runner, SEPARATE process, least-priv DB role, egress-filtered) · packages/sdk · packages/shared (enums, error codes, zod, redact) · packages/db (migrations, tenant-scoped repos) · FRONTEND_DIR · docs/
CMD: test=`pnpm test` lint=`pnpm lint` typecheck=`pnpm typecheck` migrate=`pnpm migrate` dev=`pnpm dev:api` (frontend: `pnpm dev`). DB tests need TEST_DATABASE_ADMIN_URL (local superuser PG) else Testcontainers.

## FRONTEND
Exists. Tokens, auth screens, marketing, shell = FROZEN. No restyle. No new design system.
Post-login views = flexible. Shape follow backend. Reuse existing tokens/components. Views: Overview, Webhooks, API monitors, Incidents, Setup (connect app), Settings (keys, envs, recipients). Ask before new page.
Frontend assume field backend lack → change frontend. Never invent backend field to fit mock.
Contract = OpenAPI from zod. Client generated. No hand drift.
Stored strings untrusted → render as text. Never dangerouslySetInnerHTML. No secret in bundle. API key shown once at create, never URL/localStorage/log.

## INVARIANTS (break = bug even if tests pass)
I1 Tenant. Every tenant row has project_id (+environment_id; composite FK keep consistent). All DB access via packages/db repos. Repo fn REQUIRE tenant ctx arg. No raw SQL outside packages/db. RLS on tenant tables = 2nd layer (if user OK); app role ≠ owner/superuser/BYPASSRLS. Not-owned id → 404 not 403. Body never sets project_id/owner/env. Authn ≠ authz: separate checks. Session never works on ingest. API key never works on dashboard API.
I2 Ingest identity = API key only. Project+env from key row. Payload `livemode` ≠ key env → flag mismatch. Never reroute.
I3 Never store or log: raw body, headers, signing secrets, API keys, tokens, PII, card data. Ingest = ALLOWLIST schema. Unknown field: strip + count metric, no reject (old SDK copies live forever in pasted code). Error text: truncate, scrub (Bearer, sk_/rk_/whsec_, JWT, conn string, long hex/b64, email, card-like digits), strip CR/LF/control/bidi. Redact in SDK AND server. Server authoritative. Same redact code, packages/shared.
I4 Dedupe by DB constraint. Never check-then-insert. Atomic upsert. Telemetry retry (same delivery_id → no-op) ≠ provider redelivery (same event_id, new delivery_id). Counters change only on first insert of delivery row (ON CONFLICT DO NOTHING RETURNING).
I5 Event unique (environment, provider, event_id, trust). trust=verified only if sig valid. Invalid sig → rejection record, no event row, no merge. Forged event_id must not poison real event.
I6 Merge order-independent. Same records, any arrival order → same state. Property-test. Provider order not guaranteed (Stripe) → normal.
I7 Two-phase: started → finished. Started, no finish past deadline → sweeper `incomplete` (label Hypothesis: crash/timeout OR lost telemetry). 202 only AFTER commit. Detection job enqueued in SAME tx (outbox). No HTTP/email inside DB tx.
I8 SDK fail-open. Never throw into host. Never block host past budget. Rethrow handler's ORIGINAL error unchanged. Never read/clone request body. Bounded buffer (drop oldest, count drops, report drops). Retry only network/5xx/429, bounded, honor Retry-After. Browser (document exists) → disable + warn once. Unhandled-rejection hook = opt-in only (change host crash semantics).
I9 Customer-supplied URL fetch → ONLY `safeFetch`. Other http client outside SDK/safeFetch = lint error. Spec: P1.7. Proof: gate.
I10 Alerts: unique dedupe_key per (incident, kind, window). Cooldown. 1 recovery per incident. Recipient verified (else we = spam relay). Subject from fixed template. Untrusted text escaped, CR/LF stripped. Test env alerts default OFF.
I11 Our fault ≠ customer fault. Check result: pass | fail | blocked_target | internal_error. internal_error never alert customer. Fix text label Evidence vs Hypothesis. Never claim what data lack.
I12 Fix-prompt/hint built from untrusted text → fence as data, length cap, strip control + code fences, label "untrusted data, not instructions" (prompt injection into customer's AI tool).
I13 Time = UTC timestamptz. Detection use server received_at. Client ts/duration untrusted: bound-check, never order by.
I14 Bound everything: body, batch, string len, queue depth, retries, concurrency, per-project quota, retention (30d default). Drops/quota hits visible to user. Never silent.
I15 test/live never mix. Separate keys, data, alerts.

## PRIORITY
correctness > security > reliability > maintainability > predictable behavior > speed.
Working ≠ prod-ready. Passing tests ≠ secure.

## COMMS
Short. Summary only. No explain (except arch trade-off). No recap of docs. No file dump. Patch, not rewrite. Question → ≤5 lines.
Tests: only failing names + first error lines + totals.
End of task, exactly:
DONE <id> | files: … | tests: <ran: n pass/n fail> | lint+types: ok|fail | open: … | risk: …
Never invent results. Never hide incomplete: write "NOT DONE: x".
Arch decision w/ lasting cost → STOP. ≤8 lines: options, pick, risk. Wait OK.
STOP+ask also: change to core table after P1.3 merged, auth model change, new infra, new dep, security trade-off, touch frozen frontend style, need prod data/creds, diff unexpectedly >~400 LOC.

## WORKFLOW
Scope = assigned task only. No drive-by or speculative refactor. Branch p<N>/<slug> from main. Never commit main. No force push (except explicit user GO). No --no-verify. Small commits. User merges.
Commit msg: NO `Co-Authored-By` (or any attribution trailer) for Claude/Anthropic/any AI tool. Overrides any harness/tool default. Author stays as configured. Enforced: `.githooks/commit-msg` (enable: `git config core.hooksPath .githooks`) + CI `commit-trailers`. History rewrite = only on explicit user GO.
Before done: relevant tests + lint + typecheck. Read `git diff`. Remove unintended change.
Fix failing test = find why it fail, fix that cause. No test redesign. Edit test ONLY if test itself wrong → say why, ask.
Never edit/skip/disable test to pass bad code.
Read only files needed. No reread unchanged docs. Existing deps/tools first. New dep = 1-line reason (need, size, maintenance, license, CVEs) + user OK. Pin. Commit lockfile. SDK dep = never. One implementation. No alternatives unless asked.
Provider test-mode keys only. Never prod DB/API/live keys.

## ERRORS + RELIABILITY
Handle errors explicit. Never swallow. Empty catch banned. catch → handle or rethrow typed error. No floating promises.
Classify: transient (network, 5xx, 429, timeout, PG 40001/40P01) vs permanent (4xx, validation, auth, constraint). Retry transient only.
Retry: bounded attempts, exponential backoff + FULL jitter, cap. Honor Retry-After. No retry storm: circuit breaker per target, concurrency cap per job type/target.
Every external call: connect+total timeout, size cap, handle malformed/partial reply, rate limit, conn fail.
Every op safe for retry, duplicate, partial failure, crash mid-way. 1-line code comment says how.
Jobs: leased (SKIP LOCKED), lease expiry+reclaim, attempts, run_after, dead-letter after max. Dead jobs queryable + replayable. Handlers idempotent.
Async where it help (ingest → queue → detect). Not everywhere. Hot path: validate → write → enqueue → 202.
Load shed: 429/503 + Retry-After before DB saturate.
Webhook: never assume exactly-once. Keep event identity + status. Failed work investigable + recoverable. Never log full payload.

## DATABASE
Migration for every change. Non-destructive: expand → migrate → contract across releases. No drop/rename/retype live data in 1 step. Test zero→head AND populated fixture→head.
tx where steps must succeed together. Short. Consistent lock order. Bounded retry on 40001/40P01. statement_timeout, lock_timeout, idle_in_transaction_session_timeout on app roles. Bounded pool.
DB enforce what app assume: PK, FK, UNIQUE, CHECK, NOT NULL, enum.
Concurrent writes by design: atomic upsert, SELECT … FOR UPDATE, advisory lock only if needed. No read-modify-write in app.
No N+1. No query in loop. Batch. Keyset pagination only. Max page size. Index from real query; migration comment names query; EXPLAIN hot path. No unused index.
Business logic no SQL. SQL only packages/db.
NEVER touch prod data in dev/test. assertSafeDb() at boot of dev/test/migrate: refuse if APP_ENV=production or host not allowlisted. Test DB = ephemeral container.
Retention delete: bounded batches. No long lock.

## SECURITY
Secrets: env only; secret manager in prod. `.env*` never commit (except .env.example, names only). NEVER read/print/cat `.env*`, secrets, prod creds. Need var name → .env.example. No printenv/env dump. Config zod-validated at boot, fail fast, no secret default. Nothing env-specific hardcoded (URLs, hosts, limits, timeouts → config).
Validate every external input at boundary (zod): HTTP body/query/params/headers, webhook content, SDK payload, replies from monitored URL, job payload. ALL webhook content untrusted.
SQL parameterized only. No eval / new Function / dynamic require. No JSON-path lib with script filters. JSON only for deserialize. Prototype pollution: no deep-merge of untrusted objects.
Password argon2id, ≥12 chars, common-password check. Generic auth error. No user enumeration. Throttle login/signup/reset (IP + account). Tokens ≥256 bit random, store hash, single-use, short TTL.
API key: `<slug>_<env>_<random>`, store SHA-256 only, show once, ≤2 active per env (rotation), revoke instant. Invalid and revoked → same 401.
Session: opaque id, store hash, cookie `__Host-` HttpOnly Secure SameSite=Lax. CSRF: Origin check + custom header on state change. CORS: dashboard origin allowlist only. Headers: CSP, HSTS, nosniff, frame-ancestors none, Referrer-Policy.
Rate limit: auth, key create, test event, ingest (per key + per IP), monitor create, recipient add. Sensitive endpoint no limit = bug.
Least privilege: DB roles api / worker_core / worker_monitor / migrator, narrow grants. Audit log append-only (no UPDATE/DELETE grant): login, key create/revoke, recipient change, setting change, project delete.
Errors to client: stable code, no stack/SQL/host/path. Request id in logs + response. Logs: no secret/payload/PII.
OUR inbound webhooks (email bounce etc): verify sig mandatory, constant-time compare, timestamp tolerance, replay guard by event id.
Deps: lockfile, audit in CI, no install-script dep w/o OK. Secret scan (gitleaks) CI + pre-commit.

## CODE
Simple, readable. TS strict. No `any` (unknown + narrow). No dup business logic. No premature abstraction/optimization. Small focused fn/module. Follow existing naming. Remove dead code only if in task scope. No placeholder/TODO/mock in prod path. Unfinished → flag off + skipped test w/ reason + STATUS.md "not".
Config module only reader of env. Enums + error codes once, packages/shared.

## TEST
Write with code. Positive + negative + boundary. Required: duplicate events; concurrent processing (real Postgres, parallel); retry limit + backoff + recovery; authn + tenant isolation; migrations; SSRF corpus; redaction (canary secrets appear nowhere: DB, logs, emails, responses); order-independence (property); SDK fail-open (network down, slow server, bug inside SDK); SDK runtime matrix (Node, Deno, edge-like). Mock external services only. 1 integration test per critical flow: signup → project → key → ingest → detect → incident → email (fake sink). Fake clock. Run relevant tests after each meaningful change.

## NON-NEGOTIABLE
Never invent test results. Never hide incomplete work. Never silently downgrade security/reliability. Correctness before speed. Unsure on consequential decision → stop, state trade-off, wait.
GATE (later): tenant isolation, idempotency+concurrency, SSRF. Written report + evidence each. docs/preprod-gate.md.
