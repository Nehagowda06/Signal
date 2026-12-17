# Manual tests: Phase 02 (Supabase + Stripe / Resend) and open checks

> **Which setup:** the steps below were written for running everything on your own PC (`docs/local-tunnel.md`). The hosted setup (`docs/hosting-vercel.md`) is live: dashboard https://signal-api-webhooks.vercel.app, API https://signal-api-iota.vercel.app. When testing the hosted setup, skip the local start commands and no tunnel is needed: use the dashboard address in your browser and set `SIGNAL_INGEST_URL` to the API address.

## Rules
- Stripe **test mode** only. Use a separate free Supabase project for the test app.
- Never paste keys or secrets into an AI chat.
- Mark `P` / `F` / `S`. On `F`: note ID, builder, exact error from function logs.
- Run Phase 01 file first. A break there will show up here too.
- Never tried before: `npm:` import inside Lovable or Bolt, hosted Supabase, real Stripe/Resend events. Expect surprises there.

## Start
As in Phase 01, plus tunnel (`docs/local-tunnel.md` step 6). Start dashboard with the tunnel address:
```powershell
$env:VITE_API_BASE_URL = 'http://127.0.0.1:3001'; $env:VITE_INGEST_URL = 'https://YOUR-TUNNEL.trycloudflare.com'; pnpm exec vite --host localhost --port 5173 --strictPort
```
New tunnel address each restart → update `SIGNAL_INGEST_URL` secret.

## Setup screen
| ID | Do | Expect | P/F |
|---|---|---|---|
| U1 | Supabase project → Setup step 2 | No "add this file" step; 1 secrets, 2 prompt | |
| U2 | Read `SIGNAL_INGEST_URL` | Tunnel address, no "this computer only" warning | |
| U3 | Pick Lovable, Bolt, Claude Code | Guide changes for each; source links open | |
| U4 | Copy prompt | Has `npm:@signal-sdk/monitor@0.1.0`; no key | |
| U5 | "See the code" | Same import; Resend code too | |
| U6 | Download fallback link | Gets `signal-sdk.mjs` | |
| U7 | Vercel or custom project → Setup | File download step still there | |

## Builder trials (most important)
Once per builder: Bolt, Lovable, Claude Code. Table for the app first:
```sql
create table subscriptions (id text primary key, status text);
alter table subscriptions enable row level security;
```
Stripe endpoint events: `customer.subscription.created`, `.updated`, `.deleted` only.

| ID | Do | Expect | Bolt | Lovable | Claude |
|---|---|---|---|---|---|
| B1 | Check app has Supabase Edge Functions | Yes. If not (newer Lovable apps), record and stop | | | |
| B2 | Paste Setup prompt | Builder keeps exact import and version | | | |
| B3 | Add 4 secrets as guide says | Guide's menu path is right | | | |
| B4 | Deploy | Function loads; no import error in logs | | | |
| B5 | `verify_jwt = false` applied | Stripe gets 200, not 401 | | | |
| B6 | `stripe trigger customer.subscription.created` | Row saved; event verified + processed in Signal | | | |
| B7 | Stop the API, trigger again | Your app still saves the row and answers 200 | | | |
| B8 | Only if B4 failed: file fallback | Loads with `./signal-sdk.mjs` | | | |

## Faults (on one working test app)
Change one thing, redeploy, trigger, check, undo. Do B6 once first.

| ID | Break | Expect | P/F |
|---|---|---|---|
| F1 | Wrong `STRIPE_WEBHOOK_SECRET` | "A webhook failed its security check" | |
| F2 | Remove that secret | "A secret or setting your app needs is missing" | |
| F3 | Write to a table that does not exist | "Your database refused a request…" | |
| F4 | In code, use `SUPABASE_ANON_KEY` instead of the service role key | Same refusal, mentions permissions | |
| F5 | `.update({status}).eq('id','nope').select()` | "Your database changed nothing…" | |
| F6 | Remove the `ctx.db` block | "…part of the work was skipped" | |
| F7 | Handler throws after verify | "…failed" or "…crashed"; Stripe shows 500 and retries | |
| F8 | Sleep 200 s inside handler | "…never finished" after some minutes | |
| F9 | Stripe → resend the same event | Upsert runs twice → "handled twice" (true: no duplicate guard) | |
| F10 | Turn JWT check back on | Stripe gets 401; diagnosis points at it (D3) | |
| F11 | Undo F3 or F7, resend that same event | Its incident resolves by itself | |

## Stripe event types (real events)
Trigger each, endpoint subscribed to it: `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.created|updated|deleted`, `payment_intent.succeeded`, `charge.refunded`.
| ID | Expect | P/F |
|---|---|---|
| T1 | Event type and event id shown correctly | |
| T2 | No amounts, emails, names or metadata anywhere in Signal | |
| T3 | Note any false "skipped step" incident, with event type | |

## Resend
Setup → Resend code. Table: `emails (resend_id text, status text)`.
| ID | Do | Expect | P/F |
|---|---|---|---|
| R1 | Send to `delivered@resend.dev`, add row with that email id, replay event in Resend | Event processed; status saved | |
| R2 | Same with `bounced@resend.dev` | Recorded; bounce alone is not an incident | |
| R3 | Comment out the status write | "…did not record what happened to an email" | |
| R4 | Wrong webhook secret | Security check failed | |

## Diagnosis, troubleshooting, health check
| ID | Do | Expect | P/F |
|---|---|---|---|
| D1 | New project → step 3 → "Find out why" | Says no webhook ever; guesses marked Hypothesis | |
| D2 | New project where only F1 was done → "Find out why" | Points at signing secret | |
| D3 | Add function URL as endpoint check, JWT on | Says token check likely on | |
| D4 | Wrong function name in URL | Says not deployed / wrong name | |
| D5 | Troubleshooting page | 9 problems; evidence matches what you did | |
| D6 | Setup step 4 | Good / Fix this / Not sure; nothing without data shows Good | |
| D7 | Settings → Required steps: add, switch off, delete | Each takes effect on next event | |
| D8 | Fix prompt from an F incident → paste in builder | Builder fixes the fault you made | |

## Other open checks
| ID | Check | Expect | P/F |
|---|---|---|---|
| O1 | Live site: home, platform, how it works, integrations, docs | Load; links work | |
| O2 | Live site: sign up, sign in, reset | Work; project data says not available (API not hosted) | |
| O3 | Live site `/signal-sdk.mjs` | Downloads a JavaScript file | |
| O4 | npmjs.com/package/@signal-sdk/monitor | 0.1.0, MIT, README readable | |
| O5 | npm account | Two-factor on; recovery codes saved | |
| O6 | Supabase settings | "Confirm email" on; custom SMTP works | |
| O7 | Close tunnel while function runs | App unaffected; those reports are lost (known) | |
| O8 | Non-expert test: give a friend the Setup page only | Connects without your help; note where stuck | |

## Not testable yet (do not mark as fail)
- Hosted API / worker, egress firewall, `migrator` role: deployment phase.
- Vercel (Phase 03) and custom backend (Phase 04) setup.
- Missing-webhook detection, retry storm, weekly mail: not built.
- Vercel free plan is non-commercial only: decide before charging.
