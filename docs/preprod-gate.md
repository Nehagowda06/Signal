# PRE-PROD GATE
Read ONLY when user says gate / pre-prod. Code done. Goal: PROVE 3 things. Not build new feature.
Per pillar: write report `docs/security/<pillar>-report.md`: what tested, how, result, evidence (test names + output), gaps. Any gap = BLOCK release until user accepts in writing.
Never invent evidence. Fail found → fix on branch, rerun whole pillar, not just failing test.
Prod/live data forbidden. Staging clone w/ synthetic data only.

## 1 TENANT ISOLATION
Rule: customer never reach another customer's monitoring data. Any path. Any layer.
1 INVENTORY. Table of EVERY data path: route, job, worker query, export, log line, metric, email template, cache, rate-limit key. Columns: path | tenant guard | test. Empty cell = fail.
2 DASHBOARD API. For each route × {anon, user B using user A ids, owner}: reads, writes, deletes. Not-owned → 404 identical to nonexistent (no existence leak, similar timing). Lists never contain foreign rows. Mass-assignment: body with project_id/owner_id/environment_id ignored.
3 INGEST. Key of project A cannot write/read B. Payload naming B ignored. test key cannot write live. Revoked key dead at once. Key ≠ session: key on dashboard route → 401; session on ingest → 401.
4 DB LAYER. Script (CI) fails if table with project_id lacks RLS+policy. App roles: not owner, no BYPASSRLS, no superuser. FORCE RLS or non-owner. No view/matview over tenant tables without `security_invoker`. No SECURITY DEFINER fn without review note. Bypass repo layer in test, raw query as app role → cross-tenant still blocked.
5 WORKERS/JOBS. Job payload carries tenant ids; handler re-scopes. Detectors/alerts/retention never aggregate or emit across tenants. worker_monitor role grants minimal (no users/sessions/keys tables). Cross-tenant batch ops reviewed one by one.
6 SHARED STATE. Cache/rate-limit/dedupe keys include tenant. No module-level mutable tenant context (singleton leak between requests). Concurrent requests of 2 tenants interleaved test → no bleed.
7 OUTPUT CHANNELS. Alert mail only to verified recipients of THAT project. Templates contain only that project's data. Error messages/logs: tenant id ok, other tenant data never. Metrics: no tenant labels with data.
8 IDs. Unguessable (random). No sequential ids exposed. Signed mute/unsubscribe tokens bound to recipient + project, expiry, single purpose.
9 AUTH EDGES. Session fixation, token reuse, password-reset token cross-account, email-verification race, recipient verification token cross-project.
Pass: matrix 100% covered by automated tests, all green, + manual IDOR sweep of every `:id` param. Report: matrix + results.

## 2 IDEMPOTENCY + CONCURRENCY
Rule: system look fine until duplicates land at same instant. Prove it survive.
Setup: real Postgres, ≥2 API instances + ≥2 core workers + ≥2 monitor workers, parallel load generator.
1 SAME EVENT, SIMULTANEOUS. N=50 deliveries same (provider,event_id) at once, mixed: same delivery_id (telemetry retry) and different delivery_id (provider redelivery). Expect: exactly 1 event row; delivery rows = distinct delivery_ids; counters exact; 0 unique-violation 5xx leaked; exactly 1 incident; ≤ documented bound alert mail (target 1).
2 ORDER. All permutations of {start, verified, finish, reject, call} for sample deliveries → identical final state (property test, ≥1000 cases).
3 SDK RETRY AFTER COMMIT. Server commit then connection drop → SDK retries → no double count.
4 PARTIAL FAILURE. Fault injection at each step of ingest tx and job handling: before/after insert, before/after enqueue, before/after commit, before/after email send, worker `kill -9` mid-job. Final state consistent, no orphan rows, no lost job, no duplicate effect. Outbox rows match.
5 JOB CLAIM. 2+ workers contend: each job runs once. Lease expiry after crash → reclaim → handler idempotent → same final state. Poison job → dead-letter, others unaffected.
6 SCHEDULER. 2+ schedulers: each monitor claimed once per interval. Worker down 10 min → no burst on resume. Lease expiry mid-check → single re-run.
7 ALERT. Concurrent detectors raise same incident → 1 incident. Cooldown honored under concurrency. Recovery mail exactly once. Resolve/reopen race.
8 LOCKING. Document tx + isolation + constraints each critical path rely on. Lock order consistent. Force deadlock → bounded retry on 40001/40P01, no infinite loop.
9 BACKPRESSURE + RETRY STORM. Load at multiples of expected peak: 429/503 + Retry-After appear before pool exhaustion, queue depth bounded, p95 reported, no unbounded memory. Simulate customer handler failing + provider retrying + SDK retrying → we do not amplify (retry budget, circuit breaker work).
10 CLOCK. Client clock skew ±1 day: detection uses server time; bad duration/timestamps bounded.
11 INGEST ACK. Kill DB mid-request → client never see 202.
Pass: all green over repeated runs (≥20 loops, no flake), report w/ numbers (p95, error rate, max queue depth, duplicate-mail count).

## 3 SSRF (monitor feature fetches customer URLs)
Rule: attacker controls URL. Must never reach internal network, metadata, or loopback. Must not be abusable as DDoS reflector or read oracle.
1 SINGLE EGRESS. CI grep/lint: no http client import outside packages/sdk + safeFetch. Any other outbound code path reviewed + listed (email provider API fixed host).
2 CORPUS (all must → blocked_target, same code, similar latency):
  - scheme: file:, gopher:, ftp:, data:, javascript:, dict:, ws:
  - userinfo: `http://good.com@127.0.0.1/`, `http://127.0.0.1#@good.com/`
  - numeric: `http://2130706433/`, `http://0x7f.1/`, `http://0177.0.0.1/`, `http://127.1/`, `http://0/`, `http://0.0.0.0/`
  - IPv6: `[::1]`, `[::]`, `[::ffff:127.0.0.1]`, `[::ffff:7f00:1]`, `[fd00::1]`, `[fe80::1]`, `[64:ff9b::7f00:1]`, `[2002:7f00:1::]`
  - metadata: `169.254.169.254`, `[fd00:ec2::254]`, `metadata.google.internal`, `100.100.100.200`, `169.254.170.2`
  - names: localhost, `localhost.`, `foo.localhost`, `*.internal`, `*.local`, wildcard-DNS-to-127.0.0.1 domains
  - parser tricks: backslash, tab/newline in URL, unicode dots, IDN homograph, mixed case, trailing dot, double-encoded, `%00`
  - ports: 22, 25, 3306, 5432, 6379, 8080, 9200, 2375 → blocked unless in port allowlist
  - DNS: hostname → public+private mix (all must pass) · rebinding (test resolver returns public, then private) · CNAME to internal · NXDOMAIN · slow DNS · huge answer set
  - redirects: 302 → private IP · → metadata · → file: · https→http · loop · chain > max · redirect to allowed-then-private host · relative/odd Location
  - response: slow-drip (total deadline) · infinite stream (cap) · gzip/deflate bomb (decoded cap) · giant headers · chunked weirdness · wrong content-length · non-JSON · deeply nested JSON · huge numbers · `__proto__` keys
3 PIN. Prove connect IP = validated IP (test resolver flip between check and connect → request must not follow).
4 OUTPUT. Customer sees only coarse codes + truncated asserted value (≤200, escaped, untrusted). No body echo. No resolver/internal text. Error latency does not reveal internal host existence.
5 INFRA. worker_monitor: separate service, own DB role (minimal grants), egress firewall deny RFC1918 + link-local + metadata + loopback at network layer, no cloud IAM role, metadata service hardened (hop limit / v2-only where applicable), non-root, read-only FS, no secrets besides own DB URL. Test FROM the container: curl to internal targets fails at network layer too (2nd layer proof).
6 ABUSE. Per-target-host global rate cap across projects. Min interval. Per-project monitor quota. Jitter. UA with abuse contact. Blocklist + takedown path. Consider domain-ownership verification before raising limits (user decision, ADR).
7 JSON/ASSERT. No eval, no regex ops, depth/size limits, prototype-safe parse.
8 OTHER monitor kinds (endpoint_probe, cors_check) go through same safeFetch. Verify.
Pass: corpus 100% blocked/handled in CI + staging container proof + infra proof screenshot/log. Report lists corpus, results, infra settings.

## OTHER GATES (short, still required)
- Canary secrets: inject fake `sk_live_CANARY`, `whsec_CANARY`, Bearer, JWT, conn string, card-like digits into payloads/errors/headers/SDK input → grep DB, logs, emails, API responses, metrics, fix prompts. Zero hit.
- Backup + restore drill on staging. Documented RPO/RTO. Migration rollback/forward plan. Migration dry-run on prod-like copy.
- Route table authz review (every route has declared authn + authz + rate limit).
- Headers/cookies/CSRF/CORS check on deployed staging (CSP, HSTS, nosniff, frame-ancestors, `__Host-` cookie, Origin check).
- Supply chain: lockfile, audit clean or accepted, SDK publish with provenance + 2FA, pinned versions in all docs/snippets, gitleaks clean on full history.
- Own monitoring + runbooks: alert on ingest error rate, queue lag, dead jobs, scheduler heartbeat age, email failures, DB saturation. Runbook per alert. On-call path.
- Email deliverability: SPF, DKIM, DMARC on sender domain. Bounce handling live.
- Data: retention job verified; account/project delete purge verified end to end.
- Abuse: signup throttle/bot control, quota defaults, kill-switch per project (disable ingest + monitors).
- Load test at multiple of expected peak. Soak test ≥ 24h on staging: no leak, no lag growth.
- Feature flags default off for unfinished. STATUS.md = no "partial" in prod path without user sign-off.

## EXIT
3 reports + other gates checklist, all evidence linked. User sign-off recorded in docs/STATUS.md. Only then deploy.
