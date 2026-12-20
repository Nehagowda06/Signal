# Next.js (v0, Vercel) + Stripe, monitored by Signal

Route: `app/api/webhooks/stripe/route.ts` (App Router, Node runtime). Next.js marks its Edge runtime as deprecated, so none is shown.

## Settings
`SIGNAL_API_KEY`, `SIGNAL_INGEST_URL` (both from Signal's Setup page), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
On Vercel: project → Settings → Environment Variables. Set Production and Preview separately, then deploy again.
Never start a secret's name with `NEXT_PUBLIC_`: that ships it to the browser.

## Run it
```
pnpm install --ignore-workspace
pnpm test        # builds, then sends signed events to the real server with a stand-in Signal
```
Deployed: in Stripe (test mode) add `https://<your-app>/api/webhooks/stripe`, then `stripe trigger invoice.paid`.
To see a failure in Signal, set `SIMULATE_FAILURE=true` and send it again.

## If nothing arrives
- Both Signal settings present in that Vercel environment, and deployed after adding them.
- A preview address behind Vercel's Deployment Protection answers Stripe with a login page: use the production address.
- `400 invalid signature`: the signing secret belongs to another Stripe endpoint.

`lib/store.ts` stands in for your database. Make "already processed" a unique constraint there.
