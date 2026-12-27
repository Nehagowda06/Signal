# Next.js (v0, Vercel) + Stripe, monitored by Signal

Route: `app/api/webhooks/stripe/route.ts` (App Router, Node runtime). Next.js marks its Edge runtime as deprecated, so none is shown.

## Settings
`SIGNAL_API_KEY`, `SIGNAL_INGEST_URL` (both from Signal's Setup page), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`.
On Vercel: project → Settings → Environment Variables. Set Production and Preview separately, then deploy again.
Never start a secret's name with `NEXT_PUBLIC_`: that ships it to the browser.

## Database
`lib/store.ts` changes the subscription and marks the event as done in one transaction, so a crash or a repeat never applies a payment twice or loses it. It calls a SQL function in Supabase: run [this file](../supabase-stripe/supabase/migrations/20261212000000_stripe_example.sql) in the SQL editor once, and rename the columns to fit your app. With another database, keep the shape: a unique event id and the change in one transaction.

## Run it
```
pnpm install --ignore-workspace
pnpm test        # builds, then sends signed events to the real server with a stand-in Signal and database
```
Deployed: in Stripe (test mode) add `https://<your-app>/api/webhooks/stripe`, then `stripe trigger invoice.paid`.
To see a failure in Signal, open `/api/orders/crash`, or send an event before you have run the SQL.

## Other API routes
`app/api/orders/[id]/route.ts` (App Router) and `pages/api/legacy.ts` (Pages Router) show `monitor.route` and `monitor.nodeRoute`: failing, slow and unfinished requests, reported by route name only.

## If nothing arrives
- Both Signal settings present in that Vercel environment, and deployed after adding them.
- A preview address behind Vercel's Deployment Protection answers Stripe with a login page: use the production address.
- `400 invalid signature`: the signing secret belongs to another Stripe endpoint.
