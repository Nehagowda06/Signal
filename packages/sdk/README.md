# @signal-sdk/monitor (v0.2.0)

Reports what happens **inside** your webhook handler (verified? processed? failed? double-processed?), not just that the provider delivered it. From 0.2.0 it can also watch API routes, outside API replies and configured addresses.
Server-side only. **Zero runtime dependencies. Web-standard APIs only.** Runs on Node ≥20, Deno, Bun, Vercel Node + Edge, Supabase Edge Functions.

**Fail-open by design:** it never throws into your code, rethrows your handler's *original* error, never reads the request body, never holds your signing secret, and drops (and counts) telemetry rather than slow you down or grow memory. In a browser it disables itself.

## Use

```ts
import { createMonitor } from '@signal-sdk/monitor'; // or paste dist/signal-sdk.min.mjs (single file, no imports)

const monitor = createMonitor({ getEnv: (n) => process.env[n] }); // SIGNAL_API_KEY, SIGNAL_INGEST_URL (+ SIGNAL_RELEASE, SIGNAL_DEPLOY_ENV)

export const POST = monitor.webhook({ provider: 'stripe' }, async (ctx, req: Request) => {
  const body = await req.text();
  const event = ctx.verify(() => stripe.webhooks.constructEvent(body, req.headers.get('stripe-signature')!, secret)); // YOUR verifier
  if (await alreadyProcessed(event.id)) { ctx.skippedDuplicate(); return new Response('ok'); }
  await ctx.step('update_subscription', () => db.subscriptions.upsert(/* … */));
  await ctx.fetch('email', 'https://api.resend.com/emails', { method: 'POST', /* … */ }, { timeoutMs: 5000 });
  return new Response('ok');
});
```

| API | What it does |
|---|---|
| `monitor.webhook({provider}, (ctx, ...args) => …)` | Wraps a handler; returns the same result / throws the same error. `provider`: `stripe`, `resend`, `github`, `custom:<slug>`. |
| `ctx.verify(fn, {event?})` | Runs **your** verifier. Success → signature valid + event identity (Stripe-shaped events auto-read; else pass `event`; Resend: `event: (e) => resendEvent(svixId, e)`, see the Resend notes in the project repository). Throw → reported as rejected, same error rethrown. Never calling it ⇒ "signature not checked" (a security finding). |
| `ctx.step(name, fn)` | Times a unit of work (ok/fail, ms, row count of array results). |
| `ctx.db(name, result, {expectRows?})` | Reports a Supabase result (`{ data, error, count, status }`, duck-typed, no supabase-js import) as a step and **returns it untouched**. `error` → failed step with only its Postgres/PostgREST code (`42501` RLS/privilege, `23505` unique, `23503` foreign key, `PGRST116` no row for `.single()`), never the error text. Fewer rows than `expectRows` → failed step. Writes return no rows unless you add `.select()` or a `count` option; without row information nothing is judged (one warning). Keep handling `error` yourself. |
| `ctx.skippedDuplicate()` | Your dedupe worked (good, not an incident). |
| `ctx.meta({…})` | Add identity the verifier result lacked; only used after a successful `verify`. |
| `ctx.fetch(label, url, init?, {timeoutMs?})` | `fetch` + report of **host only** (never path/query), status, ms, `timeout_set`. Timeouts are opt-in: the SDK never changes yours. |
| `monitor.edge({provider}, (request, ctx, ...rest) => Response)` | `webhook()` for `Deno.serve` / `serve`: returns `(request) => Promise<Response>`. Your Response comes back as the same object (status ≥ 400 = failed); a throw is recorded and rethrown unchanged. Never reads the body. |
| `monitor.requireEnv(names, getter?)` | Call once at start: `const missing = await monitor.requireEnv(['STRIPE_SECRET_KEY'], (n) => Deno.env.get(n))`. Reports which names have no value (names only, never values) and returns them. Opens an `env_var_missing` incident; clears when a later start finds it set. |
| `monitor.checkConfig({env?, urls?}, getter?)` | `requireEnv()` plus address checks: Signal flags a localhost, tunnel, preview or http address in a deployed app. Sends names, labels, host names and schemes, never a value, path or query. |
| `monitor.route({name}, handler)` / `monitor.nodeRoute(…)` | Tracks an API route (`Request → Response`, or Node `(req, res)`): declared route name, method, status, time. Never the real path, query or body. `shape: true` adds JSON key names and types, never values. |
| `monitor.express()` / `monitor.fastify()` | The same for every route: `app.use(monitor.express())` before your routes, or `await app.register(monitor.fastify())`. |
| `{ expect: { status?, contentType?, shape? } }` on `ctx.fetch` / `monitor.fetch` | Says what your app needs from an outside API. Judged in your app; only the verdict and key names are sent. `monitor.fetch` is for calls outside a webhook handler. |
| `webhook({provider, adapter})` | `adapter` reads event identity for a provider whose events are not Stripe-shaped. |
| `monitor.ping()` / `sendTestEvent()` / `flush()` / `close()` | Check key+URL; send one synthetic delivery; send now (bounded); flush then stop. |

A `GET`, `HEAD` or `OPTIONS` request runs your handler but is not reported: providers deliver with `POST`, and an uptime or address check must not count as a bad signature.

Outcome: handler throws → `failed`; returns a status ≥ 400 → `failed`; `skippedDuplicate()` → `skipped_duplicate`; else `processed`.
A delivery whose signature was rejected stays `rejected` (no finish record), so forged requests never look like handler failures.

## Delivery modes (`delivery`)
`waitUntil` (auto-detects `EdgeRuntime.waitUntil` on Supabase; on Vercel pass `waitUntil` from `@vercel/functions`) · `await` (default without waitUntil: ≤ `timeouts.flushMs`, default 2 s, added before your handler returns) · `background` (no waiting; best on long-lived servers). Hot-path overhead excluding the flush: p95 < 0.1 ms measured (budget 5 ms).

## Bounds
Buffer ≤ 500 records / 256 KB (overflow drops **oldest**, counted → `sdk_health`) · ≤ 2 requests in flight · ≤ 25 records / 60 KB per request · retries only for network/5xx/429 (full-jitter backoff, honors `Retry-After` capped at 30 s, ≤ 4 attempts per record) · 4xx dropped, 401/403 pause sending for 60 s · warnings rate-limited and never contain secrets.
`start` is sent early only if your handler runs > 250 ms (so a crash/timeout mid-handler is detectable); otherwise everything travels in one request.

## Security
- The API key is a **server secret**. Never ship it to a browser/edge-client bundle; the SDK refuses to run when `document` exists.
- `ingestUrl` must be https (http only for localhost); the key is never sent on redirects.
- Error messages are scrubbed in the SDK and again on the server (keys, JWTs, connection strings, emails, card-like numbers, control/bidi characters; ≤ 500 chars). No request body, headers or signing secrets are ever read or sent.
- `captureUnhandled: true` is **opt-in** and adds an unhandled-rejection listener (changes host crash semantics).

## Build / test
`pnpm --filter @signal-sdk/monitor build` → `dist/signal-sdk.mjs`, `dist/signal-sdk.min.mjs` (single file, ≈ 13 KB gzip, budget 15 KB), `dist/index.d.ts`. Pin the exact version when pasting.
Tests run the built bundle on Node 20/22/24, Deno and Bun, plus an edge-like context with only web globals.

## Licence
MIT. See `LICENSE`.
