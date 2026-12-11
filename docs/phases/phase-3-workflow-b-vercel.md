# P3 — WORKFLOW B: v0 + Vercel + Stripe
Stack: v0 (Next.js) on Vercel, Stripe. Needs P1 (+P2 patterns reuse). Core change needed → STOP, ask.

## USER
Non-expert. v0 generated Next.js App Router. Typical bugs: works in preview, dies in prod · env var set for Preview only · NEXT_PUBLIC_ misuse · body parsed before sig verify · function timeout · localhost/preview URL in config · CORS · OAuth redirect.

## FACTS (verify vs current Vercel/Next/Stripe docs BEFORE coding. Mismatch → report)
- App Router route handler: raw body via `await req.text()`. Pages Router: disable bodyParser.
- Vercel runtimes: Node (default) | Edge. `maxDuration` per route/plan. Exceed → 504 FUNCTION_INVOCATION_TIMEOUT.
- Env vars scoped Production | Preview | Development. Change needs redeploy. `VERCEL_ENV`, `VERCEL_GIT_COMMIT_SHA` available.
- `NEXT_PUBLIC_*` inlined at build → public in browser bundle.
- Background work: `waitUntil` (`@vercel/functions`) / Next `after()`. Else platform may freeze after response.
- Preview URLs unique per deploy. Deployment Protection can gate preview URLs (login) → webhook/monitor get 401/redirect.

## P3.1 REQUEST WRAPPER CORE
- `monitor.route(handler, {name})` fetch-API style `(Request)=>Response`. Works Next App Router, Edge, Hono-like.
- Record kind `request`: method, route NAME (declared template, never raw path), status class, status, ms, error code. Cardinality cap per project (≤N routes → `__other`).
- Never read/clone body. Rethrow original error. Same fail-open rules as P1.4.
- Webhook wrapper reuse this core. One impl; P4 Node adapters wrap same core.
- Tests: Node + edge-like. Streaming Response untouched. Throw/reject paths.

## P3.2 NEXT/VERCEL ADAPTER
- Inject `waitUntil` (doc for both `@vercel/functions` and `after()`). `maxDuration` option.
- Timeout-near: duration ≥ ratio × maxDuration → PROC_SLOW / `route_timeout_near`.
- Started, no finish, elapsed ≥ maxDuration → `incomplete` hint "possible platform timeout" (Hypothesis).
- Pages Router adapter minimal (req/res) over core.

## P3.3 STRIPE QUICKSTART (NEXT)
- `examples/nextjs-stripe/` runnable + CI-tested, Node AND Edge runtime. Show: `req.text()` raw body · verify before parse · `ctx.verify` · steps canonical · crash-safe idempotency · non-2xx on failure · `maxDuration` · waitUntil telemetry.
- Per guide: paste-in prompt for v0 + code · env config per Vercel env scope · test event · verify · troubleshooting.

## P3.4 ENV + URL CONFIG CHECKS
- `monitor.checkConfig({env:[names], urls:{LABEL: value}}, getter)`.
- env: report missing NAMES per `deploy_env`. Heuristic: secret-looking name with `NEXT_PUBLIC_` prefix → `ENV_PUBLIC_PREFIX_SECRET`. Preview-has / prod-missing diff.
- urls: send HOSTNAME only. Flag: localhost, 127.0.0.1, 0.0.0.0, ::1, tunnel hosts (config list), preview-pattern hosts (config list; verify vs current Vercel/builder URL shapes), http scheme in production.
- Server: `config_reports` (names + hostnames only, latest per env+deploy_env, bounded). Incidents `env_var_missing`, `config_url_suspect`.
- We CANNOT read provider-registered webhook URLs (no customer provider keys). Say so in UI.

## P3.5 PREVIEW vs PRODUCTION COMPARISON
- Per route per `deploy_env`: error rate, p95, count. Dashboard view. deploy_env enum fixed. Min sample size before flag. Label sample size.

## P3.6 CORS CHECK
- Monitor kind `cors_check`. User declares API URL + frontend origin(s) (validate origin syntax: scheme://host[:port], no path) + preflight method/headers.
- safeFetch methods allowed: GET, OPTIONS only. Fixed `Origin` + `Access-Control-Request-*`. No bodies.
- Evaluate ACAO match, ACAC, ACAM, ACAH, Vary: Origin. Faults: missing ACAO · `*` with credentials · origin mismatch (trailing slash, http/https, www) · preflight 401/404 (auth middleware catch OPTIONS) · missing allow-headers (authorization, content-type).
- Label: synthetic check from our server; browser may differ (cache, Vary).
- Incident `cors_misconfig`.

## P3.7 OAUTH REDIRECT CONSISTENCY
- Declared-config check ONLY. User declares prod origin + redirect URIs they registered. Flag: localhost/preview host · host ≠ declared prod · http vs https · trailing slash · path mismatch.
- Label "config consistency, NOT live verification with provider". Never imply provider console was checked.
- Incident `oauth_config_inconsistent`.

## P3.8 TROUBLESHOOTING + PROMPTS + READINESS (B)
- Guided pages: Vercel API route returning 500 · Vercel function timeout · CORS error after deployment · OAuth redirect URI mismatch · API request timeout in production · API works locally not in production · Supabase production env vars (when Supabase used with Vercel).
- Prompts for v0 (+ Cursor/Claude Code variant).
- Readiness: env present · no localhost/preview URLs · timeout headroom · CORS pass · OAuth config consistent · mode consistent. Unknown ≠ pass.

## P3 EXIT
Example Next app on test deployment: success, 500, timeout-near, killed fn, missing env (preview vs prod), localhost URL, CORS fail, OAuth mismatch → right incident + hint + prompt. CI green. STATUS.md truthful.

## NEXT (do not build)
post-deploy smoke test · Deployment-Protection probe hint · cron heartbeat.
