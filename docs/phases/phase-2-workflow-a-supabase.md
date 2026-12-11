# P2 — WORKFLOW A: Supabase + Stripe / Resend
Stacks: Lovable, Bolt.new, Claude Code on Supabase. Needs P1 done. Adds adapters, rules, quickstarts, diagnosis. Core change needed → STOP, ask.

## USER
Non-expert. AI builder wrote Supabase Edge Functions (Deno). Paste prompts, not code. Typical bugs: handler returns 200 on failure · ignore supabase-js `{error}` · anon key where service role needed · JWT verify left on · test/live keys mixed · no idempotency.

## FACTS (verify vs current provider docs BEFORE coding. Docs change. Mismatch → fixture + report)
- Edge Functions = Deno. JWT verify ON by default → provider webhook get 401 at gateway, handler never run. Fix: `verify_jwt=false` for that function (config.toml / deploy flag) + rely on provider signature.
- supabase-js return `{data, error}`. Does NOT throw. RLS-blocked write often = 0 rows, no error.
- Stripe sig needs RAW body. Deno needs async crypto: `constructEventAsync` + `Stripe.createSubtleCryptoProvider()`.
- Stripe: no ordering guarantee. Retry on non-2xx; schedule differs live/test. event.id = dedupe key. `livemode` on event.
- Resend webhooks signed via Svix (svix-id, svix-timestamp, svix-signature). svix-id unique per message.

## P2.1 RUNTIME PROOF
- SDK in real Supabase Edge runtime. Import via pinned `npm:` specifier + single-file fallback. No Node API.
- `EdgeRuntime.waitUntil` feature-detect. Cold-start cost measured. Bundle size.
- CI: Deno test job. Documented local smoke (`supabase functions serve`).
Exit: example fn sends telemetry end-to-end to local ingest. Both import paths work.

## P2.2 STRIPE ADAPTER
- Meta from VERIFIED event object only: id, type, livemode, created, api_version, data.object.object (type), data.object.id. NEVER amounts, emails, names, metadata.
- Fixtures (sanitized real test events): checkout.session.completed, invoice.paid, invoice.payment_failed, customer.subscription.created/updated/deleted, payment_intent.succeeded, charge.refunded.
- Provider timeout config entry. Tests use Stripe lib test-signature helper.

## P2.3 SUPABASE RESULT HELPER
- Duck-typed `{data, error, count, status}`. No supabase-js import.
- `ctx.db(stepName, result, {expectRows})`:
  - `error` → step fail PROC_DB_ERROR. Keep PG/PostgREST code (42501 privilege/RLS, 23505 unique, 23503 FK, PGRST116 no rows for single).
  - rows < expectRows, no error → step fail PROC_DB_ZERO_ROWS. Hint (Hypothesis): RLS block, wrong filter, row missing. Webhook handler needs service role key, server-side only.
- Tests: each error shape, null data, count undefined.

## P2.4 EXPECTED-STEPS RULES
- Per (provider, event_type): required step names. Missing/failed step on processed delivery → incident `payment_not_applied` (high). Evidence = step list.
- Rule OFF until user enables in UI OR canonical step name seen from quickstart code. Unannotated handler = no false alarm.
- Order-independent. Events that are legit no-ops: rule supports any_of per event family + user override.
- Tests: out-of-order events; duplicate; retry then success → auto-resolve.

## P2.5 EDGE WRAPPER + ENV CHECK
- `monitor.edge(handler)` for Deno.serve/serve. Uncaught → record → rethrow (platform still return 500). Preserve Response untouched.
- `monitor.requireEnv(names, getter)`: getter injected (Deno.env.get). Report missing NAMES only. Never values. Incident `env_var_missing`.
- Server: `config_reports` (names only, latest per env, bounded).
- Tests: throw inside, rejected promise, non-Error throw, killed mid-run → sweeper incomplete.

## P2.6 "WEBHOOK NOT TRIGGERING" DIAGNOSIS
- Evidence-based tree. Inputs: setup status, event arrival, signature results, mismatch flags, optional endpoint probe.
- Probe = monitor kind `endpoint_probe`: GET declared webhook URL via safeFetch. Classify (heuristic, label Hypothesis):
  2xx/405/400 = reachable, handler or gateway answered · 401/403 gateway-style = JWT verify likely on · 404 = wrong name/not deployed · 5xx = crashing · timeout/DNS = unreachable.
- Output: ranked hypotheses, each evidence + confidence + next action. Never state inference as fact.
- Scenarios: never any event · events stopped · all sig invalid · only live missing · all failed.
- Tests: scenario fixtures → expected ranking.

## P2.7 RESEND ADAPTER
- Svix header meta (svix-id as event id; unverified until verify ok). Types: email.delivered, email.bounced, email.complained, email.delivery_delayed (check docs for current).
- Rule: provider says delivered/bounced, app step `email_status_update` missing/failed → incident `email_status_not_applied`.
- Provider bounce itself = info, not our failure.
- Optional outbound label `resend.send` via ctx.fetch.

## P2.8 QUICKSTARTS + PROMPTS + TROUBLESHOOTING
- `examples/supabase-stripe/` runnable + CI-tested (Deno). Must show: raw body via `req.text()` · async verify · `verify_jwt=false` · service role client · crash-safe idempotency (claim row w/ status; or state change + marker in ONE tx/RPC; NEVER mark-before-work) · non-2xx on failure so provider retry · `ctx.step` canonical names (`subscription_sync`, `email_status_update`).
- Per guide: install (paste-in prompt for Lovable/Bolt/Claude Code + code) · key config per builder docs (verify) · test event (Stripe CLI trigger / dashboard test webhook) · verify in dashboard · troubleshooting.
- Guided pages (static + live evidence if project connected): Stripe webhook not working · payment ok but subscription not updated · Supabase webhook not triggering · webhook received but DB not updating · signature verification failed · duplicate webhook events · Edge Function returning 500 · webhook endpoint returning 400 · missing Supabase env vars.
- Hints + fix prompts for each SIG_/PROC_/DUP_/ENV_ code seen here.

## P2.9 READINESS CHECKS (A)
JWT gateway (probe) · service-role evidence (zero-row incidents) · env vars present · idempotency evidence (no double_processed) · mode consistent. Unknown ≠ pass.

## P2 EXIT
Example app (Edge fn + Stripe test events) triggers: success, failed DB write, zero-row RLS, duplicate, invalid sig, missing env, killed fn → right incident + hint + prompt each. CI green. STATUS.md truthful.

## NEXT (do not build)
idempotency self-test · event replay instructions · cold-start/exec-time warnings · cron/scheduled fn heartbeat.
