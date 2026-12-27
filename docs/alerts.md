# Alerts (P1.6) — as built

Flow: incident opened/resolved (P1.5) → `alert` job (same tx, outbox) → **planner** → `email_outbox` row + `mail` job per recipient (same tx) → **sender** (SMTP default, Resend optional) → `sent`.

## Decisions (per (incident, transition), recorded once in `incident_alerts`)
Order for `opened`: rule → verified recipients → project daily cap → cooldown (claimed LAST: a suppressed alert never burns it).
`resolved`: sent only if the open alert was `planned` (you hear "recovered" iff you heard "broke"); rules are not re-checked. Open decision missing (jobs ran out of order) → decided inline first.
Decisions: `planned | rule_off | no_recipients | cooldown | capped | no_open_alert | not_alertable`. Always stored → never silent (I14).
- Rules: row per (env, kind) overrides code default (live ON: failed, incomplete, double_processed, signature_invalid, unverified, env_mismatch; everything else + all of test OFF). `monitor_down` joins in P1.7, `payment_not_applied` (high) in P2.4 and `env_var_missing` (high) in P2.5 and `email_status_not_applied` (high) in P2.7: live ON.
- Cooldown: per (env, kind, subject), default 60 min, one atomic upsert (concurrent winners = 1).
- Caps: per project 50 alert mails/24 h (planner, under a per-project advisory lock) · global 100 sent/24 h (sender; excess is DEFERRED, not dropped). Set the global cap to the provider's daily limit (free Gmail ≈ 500 recipients/day).
- `isAlertableKind`: only incident vocabulary alerts (I11: `internal_error` never reaches a customer).

## Recipients
add → `pending` + verification mail → click → `verified`. Cap 5/project. Max 3 verification mails/recipient/day (one conditional UPDATE). Only the pending address ever gets mail before confirming; its mail is fixed text + two guarded values: project name (letters/digits/plain punctuation, 60 chars, no phone-length number, so nothing can become a link) and the inviter's sign-in address (read at send time under RLS: pending recipient of this project only; never stored with the mail). HTML mails: buttons only, the dots in hosts/addresses sit in their own <span> so mail apps do not auto-link them (never invisible characters: spam filters read those as phishing); the plain-text part keeps the URLs.
- Token = `<recipient id>.<base64url HMAC-SHA256(ALERT_TOKEN_SECRET, purpose|id[|nonce])>`. Verify binds a per-recipient random nonce (rotated on use/resend/TTL 48 h) → single use, revocable. DB stores the nonce, not the token; useless without the secret. (Deviation from "store hash": the token must be re-derivable by the worker at send time; nothing credential-like is at rest.)
- Status changes only via token ctx (`app.recipient_id` GUC + RLS row policy + trigger): an owner cannot verify/unmute an address by himself even with a buggy route.
- GET on `/v1/alerts/verify|mute` renders a confirm page and changes nothing (mail scanners). POST acts; mute also accepts RFC 8058 one-click (`List-Unsubscribe-Post`). Invalid/expired/reused/unknown → identical 400. Muted = until the owner removes + re-adds (re-verification).
- Bounce / complaint: `POST /v1/webhooks/email` (Svix signature, 5 min tolerance, constant-time, replay guard on `svix-id`, one tx with the suppression insert). Hard bounce (`bounce.type=Permanent`) + complaint → global `email_suppressions` (never mailed again, any project; dashboard shows `suppressed`). Soft bounces ignored.

## Sending
`mail` job = outbox row id. Load tx → send → mark tx (no network inside a DB tx). At-least-once; Resend `Idempotency-Key` / SMTP `Message-ID` = outbox id; body is a pure function of the frozen `snapshot` (+ recipient) so a retry is byte-identical.
- Eligibility re-checked at send: recipient removed / muted / unverified / suppressed → `cancelled`.
- transient (network, 5xx, 408/409, and 401/403 = our credentials) → retry with full-jitter backoff, 8 attempts; exhausted → outbox `failed` ("alert not delivered", dashboard P1.9) + job dead (replayable; replay may still send).
- 429 → deferred by Retry-After (≤1 h), attempt not burned. Permanent 4xx → `failed` at once.
- Circuit breaker (per process, 5 consecutive failures → open 60 s → one probe): while open, jobs are DEFERRED (queued, attempts not burned). Outage never loses or dead-letters an alert.
- Template: fixed subject (`[Signal] LIVE alert: <fixed label>`), plain text + minimal HTML, untrusted text scrubbed + escaped in the body only. Evidence vs Hypothesis labeled. Body text (problem code, what happened, possible causes, numbered steps) comes from the P1.8 fix guide (`docs/fix-guidance.md`); subject and heading stay fixed per KIND.

## Config
Worker mail consumer starts only if ALL of `ALERT_TOKEN_SECRET, EMAIL_FROM, PUBLIC_API_URL, DASHBOARD_URL` + the provider's keys are set (all required in production; keys per provider below); otherwise planning runs and mails wait queued (boot warns). API: `ALERT_TOKEN_SECRET` unset → verify/mute 503; `EMAIL_WEBHOOK_SECRET` unset → webhook 503 (fail closed). Production requires `ALERT_TOKEN_SECRET`; `EMAIL_WEBHOOK_SECRET` only with `EMAIL_PROVIDER=resend`.

## Email providers
`EMAIL_PROVIDER` = `smtp` (default) | `resend`. One `EmailSender` interface; `createEmailSender` (apps/worker/src/alerts/sender.ts) picks by config. New provider = new `MailProvider` variant + sender + case.
- **smtp** (apps/worker/src/alerts/smtp.ts, Nodemailer): env `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (+ `EMAIL_FROM`). Gmail MVP: `smtp.gmail.com:587`, STARTTLS **required** (no plaintext fallback; `SMTP_TLS=implicit` for 465; `none` refused outside dev/test), Google App Password, `EMAIL_FROM` = the Gmail address (Gmail rewrites other From). No domain needed. Credentials: env only (no defaults, never logged: Nodemailer `logger`/`debug` forced off; errors carry fixed text, never the server reply). Bounded: connect/greeting/socket/DNS timeouts + whole-send deadline = `EMAIL_SEND_TIMEOUT_MS`.
- SMTP errors: 421/450/451/452/454, connection/timeout, bad credentials (535) = transient (breaker, queue until fixed); Gmail quota `5.4.5` = rate_limited (defer 1 h, attempt not burned); 5xx/invalid recipient = permanent.
- SMTP limits: no bounce/complaint feed (webhook route is Resend-only), no provider idempotency key (duplicate possible after a crash between accept and mark; deterministic `Message-ID` = outbox id), `provider_message_id` stays null.
- **resend**: `RESEND_API_KEY` (+ verified domain; API `EMAIL_WEBHOOK_SECRET` for bounce suppression). Unchanged.

## Deviations / notes (for review)
- ESLint exception: `apps/worker/src/alerts/resend.ts` may use `fetch` (URL = our config, never customer input). I9's safeFetch is for customer URLs.
- New worker_core read access: `projects(id,name)`, `environments(id,project_id,kind)` (project ctx) for mail names; `email_outbox` SELECT is cross-project (holds no address/body) for the global cap.
- Not delivered: `GET /v1/projects/:projectId/alerts/undelivered` (keyset) = outbox `failed` + cancelled for suppressed address; reason `send_failed` | `address_suppressed`, never the raw error. Muted/unverified cancels not listed. Migration `1765361000000_alert_delivery_read.sql` (column SELECT grant + owner policy + index).
- Not in P1.6: dashboard banner (frontend wiring); read of alert decisions; unmute endpoint; retention of outbox/inbound events = P1.10.
