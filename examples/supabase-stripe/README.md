# Signal in a Supabase Edge Function (Stripe)

`supabase/functions/stripe-webhook/` is a working Stripe webhook, monitored by Signal. Copy it, then adapt the table.

## What it shows
- Raw body (`request.text()`) checked before anything is parsed; async verify with Web Crypto.
- `verify_jwt = false` (`supabase/config.toml`): without it the gateway answers 401 and your code never runs.
- Server-side Supabase key only (`SUPABASE_SECRET_KEYS`, else `SUPABASE_SERVICE_ROLE_KEY`), never in the browser.
- Crash-safe idempotency: one database function (`supabase/migrations/`) writes the state change and the "event done" marker in ONE transaction. Never mark an event before the work.
- Out-of-order events: an older event never overwrites a newer state.
- Non-2xx on failure, so Stripe retries.
- Step names Signal knows: `apply_payment`, `sync_subscription`, `revoke_access`, `apply_refund`, `flag_payment_failed`. Do not rename them.
- The function's database rights are revoked from the public keys (otherwise anyone could call it).

## Use it
1. Copy `supabase/functions/stripe-webhook/`, the migration and the `[functions.stripe-webhook]` block of `config.toml`.
2. Put `signal-sdk.mjs` (dashboard → Setup) next to `index.ts`.
3. `supabase db push`
4. `supabase secrets set STRIPE_SECRET_KEY=… STRIPE_WEBHOOK_SECRET=… SIGNAL_API_KEY=… SIGNAL_INGEST_URL=…` (test-mode Stripe keys first). `SUPABASE_*` are provided by the platform.
5. `supabase functions deploy stripe-webhook`
6. In Stripe (test mode), add the function URL as a webhook endpoint, then `stripe trigger customer.subscription.created`.
7. Dashboard → Events: a verified, processed delivery.

## Runtime proof functions
`proof-npm` and `proof-file` (P2.1) check **no signature**: do not copy them as webhook handlers. `proof-npm` imports `npm:@signal-sdk/monitor@0.1.0`, **not published yet** (works only against the test registry).

## Tests
- Plain Deno, real Stripe signing, the SQL in a real Postgres behind a stand-in REST server (CI): `DENO_BIN=<deno> pnpm test:edge`. Downloads the pinned `stripe` and `supabase-js` from npm; `deno.lock` here fixes versions and hashes.
- Real Supabase Edge runtime, local only (Docker + Supabase CLI): `SUPABASE_BIN=<supabase> pnpm smoke:edge`. Boot + signature only (no database there).
- Local serving needs `[edge_runtime] policy = "per_worker"`; with `oneshot` nothing reaches Signal.
- **Not tried:** hosted Supabase, real Stripe events, the database call through Supabase's own REST API.

## Measured (2026-12-11, local runtime v1.81.0, CLI 3.6.0, Windows 11 + Docker)
| | |
|---|---|
| Bundle, single file | 8.5 KB gzip |
| First request to a new worker, median of 5, three runs | without SDK 44–66 ms · with SDK 58–78 ms |
| Warm request, median | 10–15 ms |

Local numbers only: not measured on hosted Supabase. The SDK reports its runtime as `deno` there too.
