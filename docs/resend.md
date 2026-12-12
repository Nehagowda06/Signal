# Resend adapter (P2.7 as built)

Code: SDK `packages/sdk/src/resend.ts` (`resendEvent`), starter + kind mapping `packages/shared/src/step-rules.ts`, detector `stepMissing` (apps/worker), migration `1765361800000_email_status_kind`.

## What it catches
Resend says an email was delivered or bounced; your handler answered 2xx but never recorded it (step `email_status_update` missing or failed) → incident `email_status_not_applied` (high, live alert ON, test OFF, evidence). Same engine as docs/expected-steps.md; the provider picks the kind (`stepRuleIncidentKind`: resend → this kind, all else → `payment_not_applied`). No column on the rule.

## Identity
Resend sends through Svix. The event id is the `svix-id` header, NOT in the payload (payload: `type`, `created_at`, `data.email_id`, …). Use it as the `event` option:
```ts
const id = req.headers.get('svix-id'), timestamp = req.headers.get('svix-timestamp'), signature = req.headers.get('svix-signature');
const event = ctx.verify(() => resend.webhooks.verify({ payload, headers: { id, timestamp, signature }, webhookSecret }), { event: (e) => resendEvent(id, e) });
await ctx.step('email_status_update', () => markEmail(event));
```
`resendEvent(svixId, verified)` is called with the VERIFIED result only, so a forged header never gets an identity (I5; test). It reads `type`, `created_at` (→ seconds), `data.email_id` (→ object type `email`) and the id. Never recipients, subject, tags, bounce text. `livemode` stays unknown: Resend has no such field, so a test/live mismatch cannot be flagged for Resend. Provider redelivery = same `svix-id` = same event (one incident across retries, auto-resolves when a retry applies it).

## Rules
- Starter (auto-on when the step name is first seen): `email.delivered`, `email.bounced` → `email_status_update` (pasted into customer code: do not rename). `email.complained`, `email.delivery_delayed`, `email.sent` etc.: no default; a user rule can add them.
- A provider bounce is information about the recipient, not our customer's failure: a bounce the app recorded opens nothing. Only "reported but not recorded" is an incident.
- Failed step with a database code (`db_error:*`, `db_zero_rows`) → the database guidance (PROC_DB_ERROR / PROC_DB_ZERO_ROWS); else PROC_STEP_MISSING.

## Outbound label
Sending mail from the handler: `ctx.fetch('resend.send', url, init, { timeoutMs })` reports host `api.resend.com` + status + ms (never path, query or key; test). No new detector: the existing outbound ones (no timeout, timeout, http error, slow) apply.

## Verified against (2026-12-12, Resend docs via Context7)
Types `email.sent/delivered/delivery_delayed/bounced/complained/failed/received/…`; payload `{type, created_at, data{email_id, …}}`; headers `svix-id`, `svix-timestamp`, `svix-signature`. Fixtures in tests are written from these docs, not real Resend events.
