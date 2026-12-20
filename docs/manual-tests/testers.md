# Signal: full testing guide

For the 2–3 people testing the hosted, non-commercial deployment. Updated 2026-12-20.

**Dashboard:** https://signal-api-webhooks.vercel.app · **Ingest address (`SIGNAL_INGEST_URL`):** https://signal-api-iota.vercel.app

## Rules
- Stripe **test mode** only. No real customers, cards or live keys.
- Never paste a key or secret into an AI chat, a bug report or a screenshot.
- Mark each row `P` (pass), `F` (fail) or `S` (skipped).

## Report a bug
Send: test ID · what you did · what you saw · what you expected · time (with timezone) · a screenshot with no keys in it.

## Read this first
**Checked on the live site (2026-12-20):** sign in, projects, keys, webhook events, incidents and fix prompts (from the quick start below), address checks, API route table, secrets, sign-in redirects, troubleshooting, health check. Stripe test events arrived from a Supabase function.

**Never tried yet, so report anything odd:** sign-up by someone outside the owner's team, alert emails for the newer problem types, real Resend events, a real GitHub repository, a deployed Vercel or Express app, and any AI builder other than a first Lovable run.

**Where to do what**
| Order | Sections | You need | Time |
|---|---|---|---|
| 1 | A, B, Q | Browser, email; Node for Q | 30 min |
| 2 | N, T, M | The data from Q | 30 min |
| 3 | C, F, R, G | Your own test app, Stripe / Resend / GitHub | 2 h |
| 4 | D, H, I, J, K, L | Your own test app | 1 h |
| 5 | P, E | Anything you have made | 20 min |

## A. Account and navigation
| ID | Do | Expect | P/F |
|---|---|---|---|
| A1 | Sign up (password 8+ characters) | A 6-digit code arrives by email within a minute (check spam) | |
| A2 | Enter the code | Lands on Projects | |
| A3 | Sign out, sign in with a wrong password, then the right one | One general error, then Projects | |
| A4 | Forgot password → code → new password | New password works, old one does not | |
| A5 | Look at the project list | No side bar until you pick a project | |
| A6 | Create a project (Supabase, Vercel or custom) | Setup opens; side bar appears | |
| A7 | Press Ctrl K, search a page, a setting, an event | Results open the right place | |
| A8 | Sign out, sign in again | Same projects; nobody else's | |

## B. Keys and alert emails (Settings)
| ID | Do | Expect | P/F |
|---|---|---|---|
| B1 | API keys → Create new key | Spinner, then the key shown once; clicking outside does not close it | |
| B2 | Press `Copy`, paste into a text editor | Button says `Copied`; the whole key pastes | |
| B3 | Create a second key, then look for a third | Third is disabled (2 per environment) | |
| B4 | Revoke one | Asks first; marked Revoked | |
| B5 | Switch Test / Live in the top bar | Each has its own keys and data | |
| B6 | Alert emails → add a recipient | Confirmation mail arrives (check spam); status waiting | |
| B7 | Click the link in the mail, confirm | Status confirmed | |
| B8 | Send a test alert | Mail arrives | |
| B9 | Alert rules (test) → turn one problem on, cause it | One email for that problem; test rules start off | |
| B10 | Fix the fault so that problem resolves | At most one recovery email | |
| B11 | Remove a recipient | Asks first; gone | |
| B12 | Turn your network off, press Create or Add, turn it on | A clear message and "Try again"; no duplicate | |

## Q. Quick start: fill a test project with problems
No app needed. Needs Node 22+, pnpm and this repository. Sends made-up events with a **test** key.

1. Create a project called `Live check`, then a test key (B1).
2. In the repository folder:

```powershell
pnpm install
```

```powershell
pnpm --dir packages/sdk build
```

```powershell
$env:SIGNAL_INGEST_URL = "https://signal-api-iota.vercel.app"
```

```powershell
$env:SIGNAL_API_KEY = Read-Host "Test key"
```

```powershell
node scripts/live-check.mjs
```

| ID | Expect | P/F |
|---|---|---|
| Q1 | Ends with `Done: 43 records accepted, 0 lost or refused.` | |
| Q2 | Within about 5 minutes Incidents lists the 11 problems below | |
| Q3 | Run it with a wrong key | `Cannot reach Signal with this key` and nothing is sent | |

The 11: a step of a webhook failed · a webhook failed its security check · a call to another service has no time limit · one of your API routes is failing · a route close to its time limit · a request started and never finished · sign-in refused far more than usual · a route answers in two shapes · an outside API sent a web page · a setting is missing · a web address in your settings looks wrong.

## N. Screens (after Q)
| ID | Do | Expect | P/F |
|---|---|---|---|
| N1 | Overview | Counts for 24 h, latest events, open problems, address checks | |
| N2 | Webhook events: filter Failed, Processed, Failed security check; by source; by exact event type | List matches the filter; Reset works | |
| N3 | Open one event | What happened, in order; no message body | |
| N4 | Integrations | Stripe and GitHub connected, Resend not | |
| N5 | API monitors → API routes | Five routes with requests, errors, refused, unfinished, time | |
| N6 | Same on a phone or a narrow window | The errors column is still there (scroll sideways) | |
| N7 | Settings → Secrets | Names with Missing / Set, and `APP_URL: localhost` with a warning. No values | |
| N8 | Settings → Activity | Your key and setting changes, newest first | |

## T. Incidents and fix prompts
| ID | Do | Expect | P/F |
|---|---|---|---|
| T1 | Read each title and the line under it | Understandable; names the route, event, setting or service (never `[email]`) | |
| T2 | How to fix, on three different ones | Plain explanation, "may happen" marked as not confirmed, steps to fix it yourself | |
| T3 | Pick a builder → Copy fix prompt | `Copied.`; text shows below; names the fault; data fenced as untrusted | |
| T4 | Paste a prompt into your AI builder | It proposes a fix that fits the fault | |
| T5 | I've seen it, then Mark resolved | Status changes; appears under Resolved | |
| T6 | Cause the same fault again | A new open problem; the old one stays under Resolved | |

## M. Health check, guides and troubleshooting
| ID | Do | Expect | P/F |
|---|---|---|---|
| M1 | Project setup → step 04, on a new project | Nothing says GOOD without data; unknown rows say what to do | |
| M2 | Same, after Q | Failing rows say FIX THIS with why and what to do | |
| M3 | Fix a fault, resolve its incident, run again | That row turns GOOD | |
| M4 | Troubleshooting → open several topics | Clear advice; recorded incidents listed under the matching topic | |
| M5 | Webhooks not arriving? → Find out why, on a new project | Says nothing ever arrived; guesses marked as guesses | |
| M6 | Vercel or custom project → setup step 02 → "Also watch your API routes" | A prompt and code; the prompt carries no key | |

## C. Connect your own app
No app yet? Copy `examples/nextjs-stripe` or `examples/express-stripe` from the repository.
Add a Stripe test endpoint for your app and set `SIGNAL_API_KEY`, `SIGNAL_INGEST_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` where the app runs. Never give them a `NEXT_PUBLIC_` or `VITE_` name.

| ID | Do | Expect | Supabase | Vercel / Next.js | Express |
|---|---|---|---|---|---|
| C1 | Setup step 2 | Two steps (secrets, prompt); no file to add; guide for your builder | | | |
| C2 | Paste the prompt into your builder | It installs version 0.2.0 and does not write its own copy | | | |
| C3 | Deploy | App starts; no import or build error | | | |
| C4 | `stripe trigger invoice.paid` | Your app answers 200; event in Webhook events within seconds | | | |
| C5 | Remove `STRIPE_WEBHOOK_SECRET`, deploy, trigger | Problem: a setting your app needs is missing | | | |
| C6 | Put a wrong signing secret, trigger | Problem: a webhook failed its security check | | | |
| C7 | Make the database write fail (examples: `SIMULATE_FAILURE=true`), trigger | App answers 500; problem for the failed step | | | |
| C8 | Undo C7, resend the same event in Stripe | Processed; the problem resolves | | | |
| C9 | Wrong `SIGNAL_INGEST_URL`, trigger | Your app still works and answers as before | | | |
| C10 | Open a problem, give its fix prompt to your builder | The fix matches the fault you made | | | |

## F. Builder trials and Supabase faults
Once per builder (Lovable, Bolt, Claude Code, v0, Cursor, Replit). For Supabase, first create:
```sql
create table subscriptions (id text primary key, status text);
alter table subscriptions enable row level security;
```
| ID | Do | Expect | P/F |
|---|---|---|---|
| F1 | Paste the setup prompt | The builder keeps the exact import and version; note which builder | |
| F2 | Supabase: deploy, `verify_jwt = false`, `stripe trigger customer.subscription.created` | 200; row saved; event processed in Signal | |
| F3 | Write to a table that does not exist | "Your database refused a request…" | |
| F4 | Use the public (anon) key instead of the service role key | A refusal that mentions permissions | |
| F5 | `.update({status}).eq('id','nope').select()` | "Your database changed nothing…" | |
| F6 | Handler sleeps 200 s | "…never finished" after some minutes | |
| F7 | Turn the JWT check back on | Stripe gets 401; "Find out why" points at it | |
| F8 | Settings → Required steps: add, switch off, delete a rule | Each takes effect on the next event | |

## R. Resend
| ID | Do | Expect | P/F |
|---|---|---|---|
| R1 | Setup → Resend code; send to `delivered@resend.dev`, replay the event | Event processed | |
| R2 | Same with `bounced@resend.dev` | Recorded; a bounce alone is not a problem | |
| R3 | Remove the status write | A problem saying the app did not record what happened to an email | |
| R4 | Wrong webhook secret | Security check failed | |

## G. GitHub webhooks (custom project)
Setup step 2 → "See the code" has the GitHub code (or use `examples/express-stripe`). Set `GITHUB_WEBHOOK_SECRET`; in the repository: Settings → Webhooks → Add webhook, content type `application/json`.

| ID | Do | Expect | P/F |
|---|---|---|---|
| G1 | Push a commit | Event `push` in Webhook events, processed | |
| G2 | Redeliver it from Recent Deliveries | Your app answers 200; note what Signal shows (GitHub does not say whether the id stays the same) | |
| G3 | Wrong secret, push | Problem: a webhook failed its security check | |
| G4 | Make the step throw, push | A problem; its steps say to redeliver from GitHub by hand | |

## D. Address checks
| ID | Do | Expect | P/F |
|---|---|---|---|
| D1 | API monitors → add your app's public address | First result within a couple of minutes | |
| D2 | Add an address that returns 404 | Fails; a problem after repeated failures | |
| D3 | Add `http://localhost` or a private address | Refused | |
| D4 | Run now, History, pause, edit, delete | Each takes effect | |
| D5 | Add a check that expects a JSON value your API does not return | Fails and says which check | |

## H. Settings reported by your app
Needs `checkConfig()` (in `@signal-sdk/monitor` 0.2.0, or the downloaded `signal-sdk.mjs` from Setup → "Cannot install packages?"):

```js
await monitor.checkConfig({
  env: ['STRIPE_WEBHOOK_SECRET', 'NEXT_PUBLIC_FAKE_SECRET'],
  urls: { APP_URL: process.env.APP_URL },
}, (name) => process.env[name]);
```
Use a test key and start the app with `SIGNAL_DEPLOY_ENV=production` (Vercel is picked up by itself).

| ID | Do | Expect | P/F |
|---|---|---|---|
| H1 | `APP_URL=http://localhost:3000`, start | Problem about the web address; Settings → Secrets lists it with a warning | |
| H2 | Set your real https address, start again | The problem resolves by itself | |
| H3 | Set any value in `NEXT_PUBLIC_FAKE_SECRET` | Problem: a secret may be visible in the browser; the value appears nowhere | |
| H4 | Leave one listed variable unset | Problem for the missing setting, naming the deployment | |
| H5 | Look at those screens and emails | Host names only: no path, query or value | |

## I. CORS check (API monitors)
| ID | Do | Expect | P/F |
|---|---|---|---|
| I1 | Add monitor → "My website may call this API (CORS)" with your API and site address | Passes if your API allows your site. Leave request headers empty unless your site sends them | |
| I2 | Give a site address your API does not allow | After two checks: a problem naming the origin and what the server sent | |
| I3 | Allow it, wait for the next check | Resolves by itself | |

## J. Sign-in redirects (Settings)
This compares what you type: Signal does not check your sign-in provider.

| ID | Do | Expect | P/F |
|---|---|---|---|
| J1 | Enter your site address and the redirect address you registered | "These settings fit your app" | |
| J2 | Change the redirect to a localhost address, save | A warning with the reason, and a problem within a minute or two | |
| J3 | Put the right address back | Resolves by itself | |

## K. API route tracking
The code shown in Setup imports the downloaded SDK file; the npm package 0.2.0 has the same calls.

| ID | Do | Expect | P/F |
|---|---|---|---|
| K1 | Wrap one route: `export const POST = monitor.route({ name: "/api/test" }, handler)` (Express: `app.use(monitor.express())`), deploy, call it | Calls appear under API routes within a minute | |
| K2 | Make it throw, call 3+ times | "One of your API routes is failing" | |
| K3 | Fix it, call again after 15 minutes | Resolves by itself | |
| K4 | Call a protected route with a bad token 10+ times | "Sign-in is being refused far more than usual" | |
| K5 | Put an id or token in the address | It never appears in Signal: route pattern only | |
| K6 | Same route on a preview and on production, 20+ calls each, one failing | One line per deployment and a sentence naming which fails more | |

## L. Outside API replies
| ID | Do | Expect | P/F |
|---|---|---|---|
| L1 | `monitor.fetch("rates", url, {}, { expect: { shape: { rate: "number" } } })` against an address that answers that way | No problem | |
| L2 | Point it at a web page, call twice | "An outside API sent a web page…", titled `rates at <host>` | |
| L3 | Point it back, call once | Resolves by itself | |

## P. Project and account (do these last)
| ID | Do | Expect | P/F |
|---|---|---|---|
| P1 | Settings → General: rename the project | New name everywhere | |
| P2 | Delete a throwaway project | Asks first; gone; its key stops working | |
| P3 | Settings → Account → Delete my account (throwaway account only) | You must type `DELETE`; signed out; cannot sign in again | |

## E. Privacy
| ID | Do | Expect | P/F |
|---|---|---|---|
| E1 | Trigger events, then read every page and alert email | No names, emails, amounts or card data from your events | |
| E2 | With two testers: open the other's project address while signed in as yourself | Nothing of theirs shows | |

## Not built yet (do not mark as fail)
A check run right after each deploy, cron job heartbeats, missing-webhook detection, weekly summary mail, SMS or chat alerts, team accounts.
