# PROGRESS — source of truth (update after every milestone)

Rules: CLAUDE.md. Decisions: docs/adr/ (002 = PROPOSED). Updated 2026-12-27. User merges; dashboard, API and workers hosted on Vercel (free), ticks from Supabase cron (ADR 005, docs/hosting-vercel.md).

## Phase check (2026-12-27): every milestone of P1 to P4 compared with the code
| Phase | Built | Still open |
|---|---|---|
| P1 shared core | all | `migrator` role (deferred, ADR 003); user to confirm 3 P1.5 choices, ADR 002, ADR 005 hosting |
| P2 workflow A | all | P2.2: 6 of 8 Stripe samples not from real events; P2.7: samples from docs; P2.8: Bolt not tried, Lovable trial not finished; user OK |
| P3 workflow B | all | not tried inside v0; user OK |
| P4 workflow C | all | not tried inside Cursor, Claude Code or Replit; user OK |

- Not a phase item, still open: a real Google and GitHub sign-in. Pre-launch gate: separate, not run.
- Seen on the hosted platform (read from its database): all 13 problem kinds of the P3 and P4 lists opened there, sent by the demo apps and test scripts with the real SDK. Alert mail arrives, in the spam folder.
- Closed in this check (branch p4/phase-close): real Express server test (`examples/express-stripe/test/routes.test.mjs`), more Fastify endings (`apps/api/test/fastify-adapter.test.ts`), App Router and Pages Router routes in a real Next server, crash-safe Next example, Setup route code and prompt import the npm package, Setup starts on the usual builder of the project's stack, two real Stripe events as samples.
- Changed tests: `web-test/routeSnippets.test.js` expected the downloaded file (outdated since 0.2.0), now the npm package; `packages/sdk/test/runtime.test.ts` setup limit 10 s → 60 s (it timed out under load); `packages/db/test/migrations.test.ts` two limits 30 s → 180 s (they wait for the server-wide migration lock; 6 s alone). No assertion changed in the last two.
- Tests (local, 2026-12-27, one package at a time): 1912 pass, 40 skipped (Deno and other runtimes not installed here; CI runs them), 0 fail: shared 623, sdk 156, db 238, api 339, worker 357, web 165, examples 34. The db package first failed on the two limits above and passed after the change. Lint, typecheck, build clean.

## Phase 01: COMPLETE WITH ACCEPTED DEFERRALS (not fully implemented), closed 2026-12-11 on user OK
Deferred: P1.0 `migrator` role → deployment (docs/adr/003; kept deferred on user OK 2026-12-13). `SIG_MODE_MISMATCH` dropped from the spec 2026-12-13: nothing can tell it from any other wrong secret. Phase 02 started 2026-12-11.

### Exit criteria
| Criterion | Status |
|---|---|
| Scripted demo: signup → project → key → SDK success, failure, duplicate, invalid sig, incomplete → incidents + alert mail (sink) + dashboard data; monitor vs test server | done (`pnpm demo`, apps/worker/test/exit-demo.test.ts): real API + worker + monitor processes, throwaway Postgres; faked = sign-in keys, SMTP, monitored site |
| Demo in CI | done: job `smoke`, run #10 on `main` (f931ae0) |
| All tests green | done: CI run #10 (check, smoke, gitleaks, commit-trailers), SDK runtime matrix required there |
| STATUS truthful, open issues listed | done (this file) |

### Milestones (done | partial | not)
| Milestone | Status |
|---|---|
| P1.0 Foundations | partial, **deferred to deployment** (ADR 003): no `migrator` DB role; migrations run as DB admin; ownership change on live DB is the migration risk. Also: gitleaks runs in CI only (not installed on dev machine) |
| P1.1 Identity | done: account delete added. Removal of the Supabase sign-in record tested with a fake only |
| P1.2 Tenancy + keys | done: project purge added |
| P1.3 Ingest + model + state | done: randomized schema fuzz added |
| P1.4 SDK | done: published (0.2.0); runs on hosted Supabase Edge and Vercel Node in the demo apps; Vercel Edge only via harness |
| P1.5 Jobs + detectors + incidents | done: three interpretations to confirm (below) |
| P1.6 Alerts | done: undelivered banner added. Real Gmail send seen 2026-12-17 (confirmation mail, hosted); address confirm and test alert seen 2026-12-27 (landed in spam) |
| P1.7 Monitor + safeFetch | done in code: egress firewall = deploy phase |
| P1.8 Fix guidance | done: a test/live secret mix-up shows as `SIG_INVALID` (`SIG_MODE_MISMATCH` dropped from the spec) |
| P1.9 Dashboard API + frontend | done: wired to the real API, OpenAPI client, XSS render test (docs/ui-deviations.md) |
| P1.10 Retention + self-health | done: docs/operations.md |
| P1.11 Readiness | done: six checks, setup step 4 |
| P1.12 Early-gate smoke | done: runs in CI |
| P3 / P4 | see "Workflows B and C" below |

## Phase 02 (workflow A: Supabase + Stripe / Resend)
| Milestone | Status |
|---|---|
| P2.1 Runtime proof | done (CI run #13 green incl. `edge`): both import paths under Deno and in the real Edge runtime, cold start measured (examples/supabase-stripe/README.md). Hosted Supabase: runs there since 2026-12-20 |
| P2.2 Stripe adapter | partial: event fields (id, type, livemode, created, api_version, object type + id) read from the verified event only, stored order-independently; planted customer data never leaves; real Stripe 23.3.0 signing + verification in tests; 8 event types; object ID limit 64 → 100. Open: 6 of 8 fixtures are written from docs (`invoice.paid`, `payment_intent.succeeded` are real since 2026-12-27); Stripe timeout stays unset (docs give no number) |
| P2.3 Supabase result helper | done: `ctx.db(name, result, {expectRows})` returns the result untouched; `error` → failed step with only the PG/PostgREST code; fewer rows than `expectRows` → failed step; no row info (a write without `.select()`/count) is never judged, one warning. Fix codes PROC_DB_ERROR, PROC_DB_ZERO_ROWS (hints: RLS, wrong filter, missing row, admin key server-side only; builder notes checked against Supabase docs). Limit: on its own the incident exists only when the handler FAILS after the step; the handler that swallows the error and answers 2xx is covered by P2.4 |
| P2.4 Expected-step rules | done: server side (docs/expected-steps.md): table `expected_step_rules` (worker_core may only read + add), kind `payment_not_applied` (high, live alert ON), rules off until a user sets one or a starter step name is first seen (auto), five starter names, family `prefix.*` + any_of, order-independent, one incident per subject across events, auto-resolve only when every linked event recovered, fix code PROC_STEP_MISSING (db steps route to PROC_DB_*), dashboard API (list / create-or-replace / delete, 50 per environment, rate limited, audited). Settings section "Expected steps" (list, switch, delete, add; no new page). Clicked through against a local running stack 2026-12-13 |
| P2.5 Edge wrapper + env check | done: SDK `edge()` (Request-first `webhook()`, Response untouched, rethrow original) and `requireEnv()` (names only); ingest record `config` + table `config_reports` + queue `config`; incident `env_var_missing` per variable (high, live alert ON, auto-resolve when set, new stretch = new incident); fix code ENV_VAR_MISSING; SDK 9.5 KB min+gzip; Deno + Node runtime smoke extended. docs/edge-and-env.md. Settings > Function settings lists each reported name as set or missing (migration `config_reports_owner_read`: owners may read their own rows). **Not done:** Bun / Node 20 / Node 24 runs (not installed here) |
| P2.6 "Webhook not triggering" diagnosis | done: API (`GET .../diagnosis`, probe `PUT`/`POST run`/`DELETE`; `monitors.kind` `endpoint_probe` through the same scheduler + safeFetch; pure engine in `packages/shared/src/diagnosis.ts`: five scenarios + no-problem, ranked hypotheses with Evidence vs Hypothesis, one next action each; probe never alerts) + Setup page card (step 3). Card clicked through against a local running stack 2026-12-13; not run against a real Supabase function. See `docs/diagnosis.md` |
| P2.7 Resend adapter | done: SDK `resendEvent(svixId, verified)` (id from the `svix-id` header, type, created_at, email id; nothing else read; livemode unknown); incident `email_status_not_applied` (high, live alert ON) opened by the P2.4 rule engine, provider picks the kind; starter step `email_status_update` for `email.delivered` / `email.bounced`; provider bounce alone = no incident; optional `ctx.fetch('resend.send', …)` tested (host only). docs/resend.md. Fixtures are written from Resend docs, not real events; no real Resend delivery tried; Svix verification itself stays in the customer's Resend library (not run here) |
| P2.8 quickstarts + troubleshooting | partial: slice 1 done = example app `examples/supabase-stripe/functions/stripe-webhook` + SQL (one-transaction idempotency, stale-event guard, public keys revoked), Deno end-to-end test in CI (10 cases) + boot/signature case in the local Edge-runtime smoke; Setup snippet and prompt now use the step names Signal knows (the old `update_subscription` switched no rule on). Extra deps of the EXAMPLE only, user OK 2026-12-12: `stripe` 23.3.0, `@supabase/supabase-js` 2.120.0 (MIT; `deno.lock`; not covered by `pnpm audit`). Slice 2 done = per-builder guides on Setup > Install (Lovable, Bolt, Claude Code; `src/lib/guides.js`): menu paths from each builder's own docs read 2026-12-12, gaps stated in the text (adding a file, `verify_jwt`, Bolt signing secret and logs are not documented); none tried inside Lovable or Bolt; Setup prompt asks for `verify_jwt = false` on Supabase. Slice 3 done = Troubleshooting page (`/app/troubleshooting`, nine problems, live evidence from open incidents and recent runs, test events excluded; `src/lib/troubleshooting.js`); clicked through signed in against a local running stack 2026-12-13. Hint review done = SIG_/PROC_/DUP_/ENV_ hints checked against the Supabase workflow (catalog version 2): slow-handler advice no longer says to answer before saving; Bolt and Claude Code notes added for logs, secrets and one-transaction duplicates; Resend header names. Slice 4 done = example `resend-webhook` function + SQL (same one-transaction shape, `email_status_update`), 10 Deno cases in CI, Resend snippet on Setup > Install for Supabase projects; extra dep of the EXAMPLE only, user OK 2026-12-13: `resend` 6.44.0 (MIT, `deno.lock`). **Not tried:** real Resend events, hosted Supabase |
| P2.9 readiness | done: four checks added to the Phase 01 six (the gateway lets webhooks in · database writes work · required settings present · a repeat delivery is skipped). Each says what it cannot know; `unknown` when there is no evidence. No migration; fix hints `CFG_GATEWAY_BLOCKED`, `CFG_WRITES_BLOCKED`, `CFG_ENV_MISSING`, `CFG_NOT_IDEMPOTENT`. Not checked against a hosted Supabase project. |
| P2 EXIT fake app | done: in CI on `main` (run #51, 7918132) (`pnpm demo:p2`, needs `DENO_BIN`): the example function plus a deliberately fragile shop (`apps/api/test/fixtures/fake-shop`) under Deno; success/redelivery → no incident; failed write, zero-row RLS, double application, bad signature, missing setting, killed function → one incident each with the expected fix code and a prompt free of payload data. Stand-ins for Supabase REST and Stripe; **not run on hosted Supabase**. It found and fixed: (1) a GET to a wrapped function (our own endpoint probe) was reported as a bad signature; (2) the Supabase setup snippet could not catch a zero-row write (now `ctx.db` + `expectRows`). |

Approved 2026-12-11: ADR 004; Deno + Supabase CLI downloads; `npm:` path tested against a local stand-in registry (publishing not decided).

## Local run of every screen (2026-12-13)
- Whole app on a throwaway database with a stand-in sign-in service: every dashboard screen clicked through, including monitor create/edit/pause/delete and the quota and undelivered-mail banners (the last two set by hand in the database). Fixed: saving a monitor without changes reset its status; incident window could not scroll; unclear message for a refused monitor address; "Not checked" shown for a monitor with checks; readiness in the dashboard could not see reported settings.
- Full `pnpm test` with Deno: 1665 pass, 8 skipped, 0 fail; then web 89 pass after the Resend snippet. Lint, typecheck, build, `pnpm demo`, `pnpm demo:p2` pass; `pnpm audit --prod` none.
- Existing tests edited: config-reports "dashboard sees none of it" replaced by "reads own names only, writes nothing" (user OK); openapi-contract calls the new operation. Additive: one monitors test, three web tests.
- Open: one unexplained `pnpm test` failure on `main` (CI run #50, ca9a709); the next run passed.

## Local run behind a tunnel (2026-12-13, user choice: no cost, no card; real hosting later)
- Built: `TRUSTED_PROXIES` (per-address limits see the real visitor), `MONITOR_DNS_SERVERS` (Node found no working DNS server on the user's PC, so every check ended `dns_unavailable`), start commands, `scripts/local-setup.ps1`, guide `docs/local-tunnel.md`. `tsx` is now a runtime dependency of api, worker and db (same pinned version).
- Checked: production install (no dev tools) + the three start commands against a replica of the Supabase database (same image version and role permissions): sign-in (stand-in), ingest, detection, an address check on `https://example.com`, per-visitor limits; worker and monitor listen on nothing.
- **Run on the user's PC (2026-12-14):** all 20 migrations on the Supabase test project (tracking rows for files 6–9 added first), pooler with certificate, the three services, cloudflared (public address: health 200, signed-out request 401, operator page 404). Not run yet: a project, key and real events through the dashboard, email.

## Hosted pre-release test: Vercel + Supabase scheduler (2026-12-15, branch p2/vercel-hosting, ADR 005 PROPOSED)
- Built: one-shot ticks for the core worker and the monitor (`apps/worker/src/tick.ts`), the bearer-secret tick address (`tick-http.ts`), the API as a Vercel function (`apps/api/src/vercel.ts`), shared wiring so the long-running processes and the ticks cannot drift, three deployment folders (`deploy/vercel/*`), `TICK_SECRET`/`TICK_BUDGET_MS` settings, `docs/hosting-vercel.md`.
- Run: typecheck (shared, api, worker), lint on changed files, 9 new tests for the tick address and settings. NOT run here (no Docker on this PC): the database tests (`apps/worker/test/tick.test.ts`, existing worker smoke tests after the wiring change): CI runs them.
- Not done: nothing deployed, no Supabase change. Unproven until a preview deploy: Vercel builds the shared workspace code as is; Supabase `pg_net` reaches the worker addresses; Gmail SMTP from Vercel; address seen by per-IP limits.
- 2026-12-22: per-IP limits on Vercel fixed (all visitors shared one limit; entry now believes the platform's forwarded address). Tested locally, unproven until deployed.
- 2026-12-22: per-IP fix merged and seen working live. Dashboard limited to its own scripts (deployed, no blocked scripts on any screen). Daily cleanup of scheduler run history added on the hosted database. Signed-in screens walked at desktop and phone width; one phone overflow in Setup code blocks fixed (deployed, seen live). Setup now says when both key slots are used (deployed, seen live). Setup key card no longer squeezed on phones (deployed, seen live). 2026-12-23: alert mails link to the right project and Test/Live, the chosen environment survives a reload, paused checks are no longer counted on Overview (not yet deployed; the new database test runs in CI only).
- Build fix (branch p2/vercel-bundle): first Vercel deploy failed (TS2835, extensionless imports). Now bundled with esbuild via `scripts/vercel-bundle.mjs` (new build-only dependency of apps/api and apps/worker, same 0.28.2 already in the lockfile). Bundles load and the API bundle answers locally; not yet run on Vercel.
- Lint config: `tick.test.ts` joins the list of tests allowed a local server; `deploy/**` (one-line re-exports) is ignored by the linter.

## Hosted run and fixes (2026-12-16 to 2026-12-17)
- Live: API `/readyz` ready, both tick addresses answered 200 from Supabase cron. Gmail sending from Vercel works (first tries failed on a wrong app password).
- Merged: readiness fix (PR #34), top-bar search (#35, #36), dashboard cleanup from docs/dashboard-audit.md (#37, #38), manual test lists (#39), styled confirm pages (#40), recipient popup messages (#41).
- Not seen: signed-in check of the cleanup and search; confirm click + test alert.
- Open: password minimum (dashboard says 8, CLAUDE.md says 12; set in Supabase Auth); leaked-password protection off; `rls_auto_enable()` callable through Supabase REST (not ours, not looked into); per-address limits see Vercel's address; Vercel Hobby = non-commercial.

## Stripe trial on hosted Supabase (2026-12-20, test project signal-p2-test)
- `npm:@signal-sdk/monitor@0.1.0` imports and boots there. Four real test-mode events arrived with valid signatures; 3 applied by the example; `payment_intent.succeeded` is not one it handles (200 "ignored", shown as processed).
- SDK logged ingest timeouts (3 s); every event still arrived (2.8 to 12 s). Likely cause: API in US East, database in Singapore → functions now set to `sin1` (verify after deploy).
- Fixed: `requireEnv()` ignored `getEnv` when the monitor was disabled (needs a new SDK publish).
- Settings split into sections; keys and alert emails use dialogs with progress and retry; sidebar only after picking a project. Server has no idempotency key for key creation (client checks the list before retrying).

## Workflows B and C (2026-12-20, updated 2026-12-27; not signed off)
| Milestone | Status |
|---|---|
| P3.3 Next.js + Stripe quickstart | done: `examples/nextjs-stripe` built and run in CI with the published SDK; the event and its change are one transaction (the SQL function of the Supabase example, proven on real Postgres; the example's own test uses a stand-in database); dashboard code, prompt and guides. Deviation: no Edge runtime example, Next.js deprecated it. Not tried inside v0 |
| P4 Express path | done: `examples/express-stripe` built and run in CI; dashboard code, prompt and guides. Not tried in Cursor, Claude Code or Replit |
| P4.5 GitHub | done on the Express path: route in `examples/express-stripe`, dashboard code, prompt line, redelivery step in fix guidance. Any event type is accepted, so there is no event list to configure; severity `failed` = high is already the top level |
| P3.4 env + URL checks | done, deployed 2026-12-20 (live migrations applied): `checkConfig()`, per-deployment reports, address and public-secret incidents, Settings view; migration `1765362000000`. Tunnel and preview host lists hold only shapes their docs state (Lovable preview hosts are not listed there). In the npm package from 0.2.0 |
| P3.6 CORS check | done, deployed 2026-12-20 (live migrations applied): monitor type `cors_check`, safeFetch preflight (GET/OPTIONS, no redirects), incident `cors_misconfig`; migration `1765362100000` (adds a column and lets worker_core read checks of its own project) |
| P3.7 OAuth declared-config check | done, deployed 2026-12-20 (live migrations applied): Settings → Sign-in redirects, incident `oauth_config_inconsistent`; migration `1765362200000` (one new table) |
| P3.1 route wrapper, P4.1 Express/Fastify adapters, P4.2 auth spikes, P4.3 response shapes | done, deployed 2026-12-20 (live migrations applied), in npm from 0.2.0: ADR 006, migration `1765362300000` (five new tables), incidents `route_errors`, `route_slow`, `route_incomplete`, `auth_failure_spike`, `response_inconsistent`. Express 5 and Fastify both tested in a real server: success, throw, async rejection, `next(err)` (Express), caller leaves, stream |
| P3.5 preview vs production | done, deployed 2026-12-20 (live migrations applied): API monitors → API routes (per route and deployment, note only with 20+ requests on each side) |
| P4.3 response consistency | done, deployed 2026-12-20 (live migrations applied) (with the route row above) |
| P4.4 outside API checks, P4.6 provider adapter | done, deployed 2026-12-20 (live migrations applied): `expect` on `ctx.fetch`/`monitor.fetch`, incident `third_party_unexpected` after 2 wrong replies in a row, migration `1765362400000`; unexpected keys alone are not a mismatch |
| P3.2 Next/Vercel adapter | done, deployed 2026-12-20 (live migrations applied): `waitUntil`, `maxDurationSeconds` (near the limit → `route_slow`, never finished → `route_incomplete`), `monitor.nodeRoute` for Pages Router. Both run in a real Next server. On Vercel: the webhook wrapper (Pro Plan demo) and `monitor.route` (Deploy Bot demo, 32 requests seen) |
| P3.8, P4.7, P4.8 guides, prompts, health checks | done, deployed 2026-12-20 (live migrations applied): six new health checks, eleven troubleshooting topics, route prompt and code for Vercel and custom setups (npm package since 2026-12-27) |
| P3 and P4 exit | done in code: `apps/api/test/p3p4-exit.test.ts` provokes all 13 faults of both phase lists with the SDK against the real API, database and worker jobs; each raises its incident with a hint and a copy-fix-prompt. The same 13 kinds were also seen on the hosted platform. Not tried in v0, Cursor, Claude Code or Replit |

## Lovable trial (2026-12-20)
- Lovable built a Stripe webhook function, then took the dashboard's prompt unchanged: `npm:@signal-sdk/monitor@0.1.0` loaded and the function deployed. It asked for the two Signal secrets in its own form. Not done: secrets not entered, so no event seen from that app. Bolt not tried.

## Tester results (2026-12-25; report 2026-12-26)
- Passed: Phase 01 list (A7 partial, S2 queried, N3/N4 partial, X4 skipped), Setup + key + screen checks, live SDK smoke test.
- Fixed: GitHub Express code clashed with the Stripe code; copy buttons showed no 'Copied'; wording and status marks. Google/GitHub sign-in returned to the protected Vercel address: Supabase Site URL + redirect list changed 2026-12-26 (checked by redirect probe, not yet by a real sign-in).
- Not a bug: S2 ('Reports that disagree' is not the db_zero_rows flag). Open: tester's server.js needed to check two SDK reports (unknown event names, missing res.json).

## Demo apps (2026-12-26, user request; branch p3/demo-apps)
- demos/: one app per workflow, buttons make mistakes on purpose; web test runs every button with the real SDK. Demo A function deployed to the test project (public, demo events only).
- Live: signal-demo-supabase / -saas / -bot .vercel.app (2026-12-26); pages and buttons answer.
- Verified live: 3 Signal demo projects + test keys connected. Expected problems shown: Notes Shop 4, Pro Plan 5, Deploy Bot 5; retry resolved its problem (Pro Plan, Deploy Bot).
- Not: uptime check (API monitor) on the bot; unused spare test keys not revoked.

## To finish Phase 02 (needs real services, user)
1. Stripe: events arrive (above). Still open: 6 of 8 samples are not real events (P2.2); the test account has none of those types yet.
2. Real Resend events, same place.
3. Lovable and Bolt trial of the setup prompt with `npm:@signal-sdk/monitor` (P2.8 open).
4. User OK to close the phase. Pre-launch gate is separate and not run.

## Sign-up with a registered email (2026-12-14, user decision)
- Sign-up now goes to sign-in and says the account exists, instead of a code screen for a code that is never sent.
- Trade-off, accepted: the sign-up form shows whether an email is registered (relaxes the "no user enumeration" rule for sign-up only; sign-in and reset still answer alike). Supabase's own reply already differs (`identities: []`).

## Gap check, Phase 01 + 02 (2026-12-14, branch `p2/gaps-plain-ui`)
Run on a throwaway database with a stand-in sign-in and database service; real API, worker, monitor; real Deno functions; signed Stripe/Resend-style events.
- **Fixed, serious:** the dashboard's own Stripe and Resend snippets answered 500 to every event under `Deno.serve` (the SDK's `webhook()` wrapper declared no parameters, so Deno passed no request). SDK now declares the handler's parameters; snippets use `edge()`. Tests added (wrapper shape, real `Deno.serve`).
- **Fixed:** snippets did not report a missing secret (no `requireEnv`); Setup showed a this-computer-only ingest address with no warning (new optional `VITE_INGEST_URL`).
- **Plain wording:** problem titles (also in alert mails; catalog version left at 2, two tests hardcode it), Overview one-line verdict, problem window (fix prompt first, codes under "Technical details"), Setup steps and health check, event filters, check form, settings.
- **Checked OK:** 12 pretend apps with typical mistakes each raised the matching incident, the healthy one none; 6 address checks (healthy, failed assertion, timeout, 500, 404, unknown domain).
- **Open:** (1) Supabase code + prompt now import `npm:@signal-sdk/monitor@0.2.0` (file download = fallback; the hosted and Lovable trials used 0.1.0); not tried inside Lovable or Bolt, or on hosted Supabase. (2) Not run against a hosted Supabase function, real Stripe/Resend events or real mail. (3) Vercel and Express snippets not run (later phases). (4) Causes and manual steps are still technical. (5) Menu labels unchanged (shell is frozen).

## Branches
All Phase 01 work merged into `main` (PR #5, f931ae0, 2026-12-11).
Redundant old locals: `p1/win-portability-fixes`, `p1/openapi-monitors`, `p1/monitor-run-now`, `p1/api-contract`.

## Migrations
All 26 applied to the hosted database (2026-12-27).

## Tests (full local run 2026-12-11, Windows 11 + Testcontainers, top of the stack)
- 1217 pass, 5 skipped, 0 fail: shared 444, sdk 69 (+4 runtime-matrix: runtimes not installed here), db 182, api 251 (+1 opt-in live), worker 254, web 17. Lint, typecheck, build clean. Both new migrations down + up checked once by temp test.
- `pnpm audit --prod`: none. Dev tree: 4 moderate (glob/minimatch under testcontainers); CI fails only on high.
- One unexplained one-off SDK test-file failure earlier today (probably build-hook timeout, not confirmed); not reproduced in later runs.
- Browser-checked against a throwaway DB: sign-in, projects, overview, events, incidents, monitors list, settings, integrations, new project, setup 1–4, account delete, sign-out. Not clicked: monitor create/edit/delete, quota + undelivered banners (unit-tested).
- Not exercised: real DNS/TLS to the internet, egress firewall, real Supabase admin delete, real mail.

## Tests, Phase 02 (2026-12-11, local, with Deno)
- P2.1: 1220 pass, 7 skipped. P2.2: 1233 pass, 7 skipped, 0 fail (two full runs). `pnpm smoke:edge`: 3 pass. Lint, typecheck, build clean.
- One-off: `/readyz 503 when DB gone` timed out once at 30 s inside a full run (passes alone, passed in two full reruns). Same family as the migration test: creating and migrating a test database gets slower with every migration.
- Existing tests edited (listed): migrations "populated fixture → head" limit 30 s → 180 s (user OK); ingest order-independence test now carries the two new event fields.

- P2.4: 1367 pass, 7 skipped, 0 fail (full run with Deno); `pnpm smoke:tenant` 66, `pnpm smoke:ingest` 3, `pnpm demo` pass. Lint, typecheck, build clean; `pnpm audit --prod` none. Migration down + up checked once by hand with rows of the new kind present (not a permanent test).
- Existing tests edited (listed, additive): openapi-contract test exercises the three new operations. No other test touched.
- Earlier flaky `/readyz 503 when DB gone` and worker boot smoke passed in this run (not reproduced); the test-database creation time still grows with every migration.

- P2.6 UI: web tests 50 pass (17 new, none edited); eslint src/web-test clean; `pnpm build` ok.
- P2.8 slice 2 (frontend only): web tests 60 pass, lint and build clean; backend suite not rerun (no backend change). Guide block checked visually as a standalone page with the real stylesheet, not inside the signed-in app.
- P2.8 slice 1 (local, with Deno): full `pnpm test` 1593 pass, 8 skipped, 0 fail (shared 546, sdk 132 (+3 skipped), db 229, api 332 (+5 skipped), worker 301, web 53); lint, typecheck clean. Two earlier full runs each had one timing failure, fixed (user OK, no assertion changed): sdk `core.test.ts` happy path sets `earlyStartMs` 10 s (a handler over 250 ms sends `start` as its own request; reproduced); api `/readyz 503 when DB gone` limit 30 s → 180 s (database creation waits on the cluster-wide migration lock). `pnpm smoke:edge` 4 pass (real Edge runtime v1.81.0). Spec seed says `subscription_sync`; the user-approved starter name `sync_subscription` is used.
- P2.7 (full run with Deno): 1580 pass, 7 skipped, 0 fail: shared 546, sdk 132 (+3 skipped), db 229, api 322 (+4 skipped), worker 301, web 50. Lint, typecheck, build clean. Existing test edited (additive, listed): shared `step-rules.test.ts` starter-set test now expects the two Resend entries and the name `email_status_update` (provider assertion widened by exactly that one provider).
- P2.6: 1545 pass, 7 skipped, 0 fail (full run with Deno); `pnpm smoke:tenant` 66, `pnpm smoke:ingest` 3, `pnpm demo` pass. Lint, typecheck, build clean; `pnpm audit --prod` no known vulnerabilities. Migration down then up tested with rows present (permanent test)
- Existing tests edited (listed, additive): openapi-contract test exercises the four new operations. No other test touched.
- P2.5: 1458 pass, 7 skipped, 0 fail (full run with Deno; Node current + Deno + edge-like runtimes ran, Node 20/24 + Bun not installed); `pnpm smoke:tenant` 66, `pnpm smoke:ingest` 3, `pnpm demo` pass. Lint, typecheck, build clean; `pnpm audit --prod` none. Migration down + up checked once by hand with rows present (not a permanent test). `pnpm smoke:edge` (Supabase CLI + Docker images) not run for P2.5.
- Existing tests edited (listed, additive): SDK runtime matrix smoke script + test now also run `edge()` and `requireEnv()` (expected record kinds list gains config/start/verified/finish; canary value added to the leak check). No other test touched.

## Needs the user
1. Confirm the three P1.5 choices (open notes below), ADR 002 (limits + Gmail) and ADR 005 (hosting).
2. Try the Setup prompt in Lovable (enter the two secrets) and Bolt; optional: v0, Cursor, Claude Code, Replit.
3. Sign in once with Google and once with GitHub.
4. OK to close P2, P3 and P4.

## Commits (main, first-parent)
- #1 P1/foundations · #2 react-router-dom 7.18.7 (audit) · #3 commit-trailer rule · #4 P1/sdk · #5 P1.5 jobs/detectors/incidents · #6 P1.6 alerts · #7 Gmail SMTP provider · #8 P1.7 monitor + safeFetch · #9 RLS policies for global tables (migration 9) · #10 P1.8 fix guidance.
- Commit rules: NO `Co-Authored-By`, `Claude-Session` or any AI attribution trailer; no Claude as author/committer/reference in commits or PR text. Git identity = repo owner. Enforced by `.githooks/commit-msg` (`git config core.hooksPath .githooks`) + CI `commit-trailers`. No force-push without explicit user GO.

## Open notes from earlier milestones
- **P1.7 review points:** (1) `monitor_down` added to the `incidents_kind` + `alert_rules_kind` CHECKs (P1.5/P1.6 tables). (2) `worker_monitor` can read/update monitor rows across projects (claim is global); writes limited by column grants, lease + `config_version` fencing; check/job INSERT need project ctx; no access to incidents, alerts, recipients or other jobs. (3) `blocked_target` and `internal_error` are neutral: never alert, never move streaks. (4) Per-target-host cap is per-process (shared store deferred to deploy). (5) API validates the URL statically; DNS-based blocking happens at run time. (6) No gzip decoding: compressed body + assertions → `bad_json`. (7) SERVFAIL = `dns_fail` (customer); resolver timeout/refused = `dns_unavailable` (ours). (8) Deleting a monitor resolves its incident silently (no recovery mail). (9) Egress firewall, non-root, no cloud role = deploy-phase controls (not provable in this sandbox). (10) Diff >400 LOC (one milestone). (11) `monitor_down` fix text: P1.8 `MON_*` codes.
- **Supabase test project (applied 2026-12-10 on user OK):** migrations 1–9 (roles … ingest, jobs_incidents_p1_5, alerts_p1_6, monitors_p1_7, global_tables_rls_p1_8 = migration 9, applied on user OK; verified 3 policies, no public table has RLS without a policy). Verified: RLS forced on all tenant tables, Data API roles hold no grants. **Finding:** Supabase's `ensure_rls` trigger auto-enabled RLS (no policies = default deny) on the two global tables `email_suppressions`, `inbound_webhook_events` → bounce webhook insert + worker read would fail there (plain Postgres hid it; SMTP MVP unaffected). **Fixed by migration 9 `1765360800000_global_tables_rls.sql` (merged PR #9, applied to Supabase).** New db test fails any public table with RLS but no policy.
- **Needs from user before real mail (Gmail SMTP, no domain needed):** Google account with 2-Step Verification + an App Password; set on the worker (env only, never committed): `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` (= the Gmail address; Gmail rewrites other From addresses), `ALERT_TOKEN_SECRET` (≥32 random chars), `PUBLIC_API_URL`, `DASHBOARD_URL`; API needs `ALERT_TOKEN_SECRET`. Free Gmail ≈500 recipients/day: keep `ALERT_GLOBAL_DAILY_CAP` ≤ 100 (default). Without them nothing is mailed (mails wait queued; routes fail closed). Resend (opt-in): `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + verified domain + API `EMAIL_WEBHOOK_SECRET`.
- **SMTP limits (accepted for MVP):** no bounce/complaint feed (webhook route is Resend-only; recipients are verified before any alert, which limits bounces); no provider idempotency key → crash between server-accept and DB mark can duplicate one mail (mitigated by deterministic `Message-ID` = outbox id); no real-Gmail test run (needs credentials; tests use a local fake SMTP server).
- **P1.6 review points (merged):** (1) eslint exception: `fetch` allowed in `apps/worker/src/alerts/resend.ts` only (our configured URL, not customer input). (2) Verify token = HMAC(secret, id|nonce), DB stores the nonce not a hash (worker must re-derive it at send time). (3) `worker_core` gained read of `projects(id,name)`, `environments(id,project_id,kind)` (own project) and cross-project SELECT on `email_outbox` (no address/body) for the global cap. (4) Diff is large (>400 LOC; one milestone, expected). (5) No unmute endpoint (not in spec). (6) Per-kind fix text: done in P1.8.
- **P1.5 open interpretations (confirm):** (1) auto-resolve only `failed` + `incomplete`; other kinds manual. (2) outbound `network`/`aborted` not detected (not in spec). (3) Stripe documents no webhook timeout → `slow` off for stripe, `incomplete` uses config default (Resend's 30 s is Svix's figure).
- Per-IP/per-key rate limits per-process (shared store deferred to deploy). GH Actions not SHA-pinned. SDK `@signal-sdk/monitor` published to npm by hand, MIT (no publish workflow): 0.1.0 on 2026-12-14, 0.2.0 on 2026-12-20; `ingestUrl` has no default (backend host undecided).
- SDK runtimes: Supabase Edge and Vercel Node run for real (demo apps); Vercel Edge only via harness.

## Frontend
Dashboard views read the real API (no mock data). Marketing, tokens, shell: unchanged. Auth: sign-up confirmation and password reset use emailed 6-digit codes (user request 2026-12-13; `docs/auth-email-codes.md`): three screens added in the existing card style. Flows run against a local Supabase Auth v2.199.0 with a fake mailbox, in code and in the browser. **Not done:** real Gmail delivery, hosted project settings and templates (by hand, see the doc). Workflow-specific provider checks = Phase 2+. Google and GitHub sign-in (user request 2026-12-13, `docs/adr/005-social-login.md`): buttons on sign-in and sign-up, shown only when Supabase reports the provider on. Checked against a local stand-in; not against real Google or GitHub. **Needs the user:** provider setup, `docs/auth-providers.md`.
