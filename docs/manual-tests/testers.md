# Signal: tester checklist

For the 2–3 people testing the hosted, non-commercial deployment. Updated as features are added.

**Dashboard:** https://signal-api-webhooks.vercel.app · **Ingest address (`SIGNAL_INGEST_URL`):** https://signal-api-iota.vercel.app

## Rules
- Stripe **test mode** only. No real customers, cards or live keys.
- Never paste a key or secret into an AI chat, a bug report or a screenshot.
- Mark each row `P` (pass), `F` (fail) or `S` (skipped).

## Report a bug
Send: test ID · what you did · what you saw · what you expected · time (with timezone) · a screenshot with no keys in it.

## A. Account and navigation
| ID | Do | Expect | P/F |
|---|---|---|---|
| A1 | Sign up, confirm the email, sign in | Lands on Projects | |
| A2 | Look at the project list | No side bar until you pick a project | |
| A3 | Create a project (Supabase, Vercel or custom) | Setup opens; side bar appears | |
| A4 | Press Ctrl K, search a page, a setting, an event | Results open the right place | |
| A5 | Sign out, sign in again | Same projects; no one else's | |

## B. Keys and alert emails (Settings)
| ID | Do | Expect | P/F |
|---|---|---|---|
| B1 | API keys → Create new key | Spinner, then the key shown once; cannot close by clicking outside | |
| B2 | Create a second key, then look for a third | Third is disabled (2 per environment) | |
| B3 | Revoke one | Asks first; marked Revoked; your app using it stops reporting | |
| B4 | Switch Test / Live in the top bar | Each has its own keys and data | |
| B5 | Alert emails → Add recipient | Confirmation mail arrives (check spam); status "Waiting" | |
| B6 | Click the link in the mail, confirm | Status "Confirmed" | |
| B7 | Send a test alert | Mail arrives | |
| B8 | Remove a recipient | Asks first; gone | |
| B9 | Turn your network off, press Create or Add, turn it on | A clear message and "Try again"; no duplicate | |

## C. Connect an app
Pick at least one. No app yet? Copy `examples/nextjs-stripe` or `examples/express-stripe` from the repository.
Add a Stripe test endpoint for your app, and set `SIGNAL_API_KEY`, `SIGNAL_INGEST_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` where the app runs.

| ID | Do | Expect | Supabase | Vercel / Next.js | Express |
|---|---|---|---|---|---|
| C1 | Setup step 2 | Two steps (secrets, prompt); no file to add; guide for your builder | | | |
| C2 | Paste the prompt into your builder | It installs version 0.2.0 and does not write its own copy | | | |
| C3 | Deploy | App starts; no import or build error | | | |
| C4 | `stripe trigger invoice.paid` | Your app answers 200; event in Webhook events within seconds | | | |
| C5 | Remove `STRIPE_WEBHOOK_SECRET`, deploy, trigger | Incident: a setting your app needs is missing | | | |
| C6 | Put a wrong signing secret, trigger | Incident: a webhook failed its security check | | | |
| C7 | Make the database write fail (examples: `SIMULATE_FAILURE=true`), trigger | App answers 500; incident for the failed handler | | | |
| C8 | Undo C7, resend the same event in Stripe | Processed; the incident resolves | | | |
| C9 | Stop Signal from being reached (wrong `SIGNAL_INGEST_URL`), trigger | Your app still works and answers as before | | | |
| C10 | Open an incident, copy the fix prompt, give it to your builder | The fix matches the fault you made | | | |

## G. GitHub webhooks (custom project)
Setup step 2 → "See the code" has the GitHub code (or use `examples/express-stripe`). Set `GITHUB_WEBHOOK_SECRET`; in the repository: Settings → Webhooks → Add webhook, content type `application/json`.

| ID | Do | Expect | P/F |
|---|---|---|---|
| G1 | Push a commit | Event `push` in Webhook events, processed | |
| G2 | Redeliver it from Recent Deliveries | Your app answers 200; note what Signal shows (GitHub does not document whether the id stays the same) | |
| G3 | Wrong secret, push | Incident: a webhook failed its security check | |
| G4 | Make the step throw, push | Incident; its fix steps say to redeliver from GitHub by hand | |

## D. Address checks
| ID | Do | Expect | P/F |
|---|---|---|---|
| D1 | API checks → add your app's public address | First result within a couple of minutes | |
| D2 | Add an address that returns 404 | Fails; incident after repeated failures | |
| D3 | Add `http://localhost` or a private address | Refused | |
| D4 | Pause, edit, delete a check | Each takes effect | |

## H. Settings and address checks
Needs `checkConfig()`, which the npm package does not have yet: use the downloaded `signal-sdk.mjs` (Setup → "Cannot install packages?"). Example:

```js
await monitor.checkConfig({
  env: ['STRIPE_WEBHOOK_SECRET', 'NEXT_PUBLIC_FAKE_SECRET'],
  urls: { APP_URL: process.env.APP_URL },
}, (name) => process.env[name]);
```
Use a test key and start the app with `SIGNAL_DEPLOY_ENV=production` (on Vercel this is picked up by itself).

| ID | Do | Expect | P/F |
|---|---|---|---|
| H1 | Set `APP_URL=http://localhost:3000` and start | Incident "An address in your settings looks wrong"; Settings → Secrets lists `APP_URL: localhost` with a warning | |
| H2 | Set `APP_URL` to your real https address, start again | The incident resolves by itself | |
| H3 | Set any value in `NEXT_PUBLIC_FAKE_SECRET` | Incident "A secret may be visible in the browser"; the value appears nowhere | |
| H4 | Leave one listed variable unset | Incident for the missing setting, naming the deployment | |
| H5 | Look at every new screen and email | No URL path, query or value anywhere, only host names | |

## I. CORS check (API monitors)
| ID | Do | Expect | P/F |
|---|---|---|---|
| I1 | API monitors → Add monitor → "My website may call this API (CORS)", with your API address and your site address | Check passes if your API allows your site | |
| I2 | Give a site address your API does not allow | After two checks: incident "Your API would refuse calls from your site", naming the origin and what the server sent | |
| I3 | Allow it, wait for the next check | The incident resolves by itself | |

## J. Sign-in redirects (Settings)
| ID | Do | Expect | P/F |
|---|---|---|---|
| J1 | Settings → Sign-in redirects. Enter your site address and the redirect address you registered | "These settings fit your app" | |
| J2 | Change the redirect to a localhost address, save | Warning with the reason, and a problem in Incidents within a minute or two | |
| J3 | Put the right address back | The problem resolves by itself | |

This compares what you type: Signal does not check your sign-in provider.

## K. API route tracking (the code shown imports the downloaded SDK file; npm 0.2.0 has the same calls)
| ID | Do | Expect | P/F |
|---|---|---|---|
| K1 | Wrap one API route: `export const POST = monitor.route({ name: "/api/test" }, handler)` (Express: `app.use(monitor.express())`), deploy, call it a few times | Calls appear under API routes within a minute | |
| K2 | Make the route throw, call it 3+ times | "One of your API routes keeps failing" in Incidents | |
| K3 | Fix it and call it again after 15 minutes | The incident resolves by itself | |
| K4 | Call a sign-in protected route with a bad token 10+ times | "Far more requests than usual are refused at sign-in" | |
| K6 | API monitors page → API routes. Wrap the same route on a preview and on production and call each 20+ times, one of them failing | One line per deployment, and a sentence naming which fails more, with the request counts | |
| K5 | Put an id or token in the address when calling | It never appears in Signal: only the route template | |

## L. Outside API replies (downloaded SDK file)
| ID | Do | Expect | P/F |
|---|---|---|---|
| L1 | Call an outside API with `monitor.fetch("rates", url, {}, { expect: { shape: { rate: "number" } } })` against an address that answers that way | Nothing in Incidents | |
| L2 | Point it at a web page instead, call twice | "An outside API is answering unexpectedly", saying a web page came back | |
| L3 | Point it back, call once | The incident resolves by itself | |

## M. Health check, guides and setup (workflows B and C)
| ID | Do | Expect | P/F |
|---|---|---|---|
| M1 | Project setup → step 04, on a new project | Nothing claims GOOD without data: unknown rows say what to do | |
| M2 | After I2 (failing CORS), J2 (wrong redirect) or K2, run the health check again | The matching row says FIX THIS, with why and what to do | |
| M3 | Fix the fault, wait for the incident to resolve, run again | The row turns GOOD | |
| M4 | Vercel or custom project → setup step 02 → "Also watch your API routes" | A prompt and code are there; the prompt carries no key | |
| M5 | Give that prompt to your builder, with signal-sdk.mjs added to the project | It uses the file, routes show under API monitors, the app behaves as before | |
| M6 | Troubleshooting → open the new topics (CORS, timeouts, sign-in…) | Advice reads clearly; recorded incidents are listed under the matching topic | |

## E. Privacy
| ID | Do | Expect | P/F |
|---|---|---|---|
| E1 | Trigger events, then read every page | No names, emails, amounts or card data from your events anywhere | |

## Not built yet (do not mark as fail)
Route and error-rate tracking, sign-in failure spikes,  preview vs production error rates, response-shape and third-party API checks.
