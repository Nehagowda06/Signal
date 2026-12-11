# P4 — WORKFLOW C: Custom backend + external APIs
Stacks: Cursor, Claude Code, Replit + Node.js / PostgreSQL / Firebase + GitHub, payment providers, 3rd-party APIs. Needs P1–P3 (reuse P3.1 request core). Core change needed → STOP, ask.

## USER
More technical, less guarded. AI-written Express/Fastify code. Typical bugs: no error handling · requests without timeouts · wrong auth handling · inconsistent response shapes · unhandled async failures · fix one thing, break another · no monitoring after deploy.

## FACTS (verify vs current docs BEFORE coding. Mismatch → report)
- Express: sig verify needs `express.raw({type:'application/json'})` BEFORE `express.json()` on webhook route.
- Node default behavior on unhandled rejection = crash. Adding a listener changes that. → opt-in only.
- GitHub: `X-Hub-Signature-256`, `X-GitHub-Event`, `X-GitHub-Delivery`. GitHub does NOT auto-redeliver failed deliveries (manual/API redeliver) → failed = lost until redelivered. Verify.
- Long-running servers (Replit, Railway, Render) ≠ serverless: restarts matter, waitUntil irrelevant.

## P4.1 NODE ADAPTERS
- Express + Fastify adapters over P3.1 core. Route TEMPLATE from framework (`req.route.path`, Fastify route url), never raw URL.
- Error middleware ordering doc. Raw-body doc + example. SDK never touch body.
- Tests (supertest / fastify inject): success, throw, async reject, next(err), aborted client, streaming.

## P4.2 REQUEST TRACKING + AUTH FAILURES
- Record per route: count, status class, p95, error code. Cardinality cap (`__other`).
- Auth failure tracking: 401/403 ratio per route per `deploy_env`/`release`. Spike = rolling window vs baseline, min sample size, thresholds config. Incident `auth_failure_spike`. Hint: "works local, fails after deploy" causes (secrets, issuer/audience, cookie domain/SameSite/Secure, CORS credentials, clock skew) as Hypotheses.
- `release` tag (git sha via injected getter) stored. Regression-after-deploy = NEXT.

## P4.3 RESPONSE CONSISTENCY
- Opt-in per route (`shape:true`). Wrapper `response.clone()` read bounded: only JSON content-type, size ≤ cap, else skip. Memory-safe.
- Shape FAMILY (not values): json-object-with-error-key · json-object-with-message-key · json-other · text/html · empty · non-json.
- Fingerprint = sorted key paths + primitive types, depth ≤3, ≤1 KB canonical. Hash + canonical stored. No values.
- Incident `response_inconsistent`: same route + status class shows ≥2 families in window, min sample.
- Tests: large body skipped, stream untouched, binary, invalid JSON.

## P4.4 3RD-PARTY API VALIDATION
- `ctx.fetch`/`monitor.fetch(label, url, init, {expect})`. expect = {status:[…], contentType:'json', shape:<minimal spec>}.
- Shape spec language in packages/shared. SDK evaluates, sends result only: match | mismatch + missing/extra KEY PATHS + status + content-type class. No values.
- Mismatch → incident `third_party_unexpected`. HTML instead of JSON = common (error page) → dedicated hint.
- Opt-in. Bounded clone read. Timeout rules from P1.4 stay.

## P4.5 GITHUB ADAPTER
- Header meta: event type, delivery id (event id), verified via customer closure.
- Events: push, pull_request, deployment_status (+config list). Failed delivery hint: redeliver in GitHub webhook settings → Recent Deliveries.
- Severity higher for failed (no auto retry).

## P4.6 PROVIDER ADAPTER INTERFACE
- `ProviderAdapter {id, extractMeta(headers, verifiedEvent?), eventIdSource, livemodeSource, timeoutConfig}`. Adding provider = adapter + fixtures + tests. NO core change.
- Docs stub for Paddle, Lemon Squeezy, Clerk = NEXT. Do not ship unverified adapters.

## P4.7 READINESS AGGREGATOR
- Registry from P1.11 + checks A/B/C. Checklist UI: pass/fail/unknown + evidence + hint. Unknown ≠ pass. Per-check "cannot know" note.
- Checks (C): outbound timeouts set · error handling evidence (handler outcomes reported) · duplicate safety evidence · auth failure rate sane · response consistency · monitoring receiving data.
- Overall score = NEXT. Do not fake a number.

## P4.8 GUIDES + PROMPTS
- Guided pages: how to debug API errors · monitor API failures · track failed requests · detect duplicate API requests (explain webhook dup now; API dup = NEXT) · monitor webhook processing · debug production errors · test if my SaaS is production ready (→ readiness).
- Prompts: Cursor, Claude Code, Replit. Fix-prompt injection tests extend.

## P4 EXIT
Example Express + Fastify apps: error, no-timeout call, 401 spike, mixed error shapes, 3rd-party HTML reply, GitHub failed delivery → right incident + hint + prompt. Readiness page aggregates A+B+C. CI green. STATUS.md truthful.

## NEXT (do not build)
Firebase Functions capture · Replit restart detection (boot_id heartbeat) · regression-after-deploy warning · cron heartbeat · MCP integration (incident text = untrusted in tool output) · POST/auth monitors (needs encrypted secret store → ADR first) · API duplicate-request detection (customer idempotency-key hash) · Paddle/Lemon Squeezy/Clerk adapters · readiness score.
