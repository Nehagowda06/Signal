# Node (Express) + Stripe, monitored by Signal

For apps built with Cursor, Claude Code or Replit. Route: `POST /webhooks/stripe` in `server.mjs`.
Register it with `express.raw` BEFORE any `express.json()`: the signature is checked against the raw body.

## Settings
`SIGNAL_API_KEY`, `SIGNAL_INGEST_URL` (both from Signal's Setup page), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
Put them in your host's secrets. Restart or publish again after changing one.

## Run it
```
pnpm install --ignore-workspace
pnpm test        # sends signed events to the real server with a stand-in Signal
pnpm start       # needs the four settings in the environment
```
Deployed: in Stripe (test mode) add `https://<your-app>/webhooks/stripe`, then `stripe trigger invoice.paid`.
To see a failure in Signal, set `SIMULATE_FAILURE=true` and send it again.

## If nothing arrives
- Both Signal settings present on the running server.
- Signature rejected: the signing secret belongs to another Stripe endpoint, or `express.json()` ran first.

`store.mjs` stands in for your database. Make "already processed" a unique constraint there.
