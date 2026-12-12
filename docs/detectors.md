# Detectors, jobs, incidents (P1.5 as built)

Code: detectors `apps/worker/src/detectors/`, job queue `packages/db/src/jobs.ts`, incident repo `packages/db/src/{detect,incidents}.ts`, provider table `packages/shared/src/providers.ts`, migration `1765360500000_jobs_incidents.sql`.

## Detectors (pure `fn(facts, ctx) → findings`; synthetic deliveries never produce findings)
| kind | fires when | severity | basis / confidence | subject_key | link |
|---|---|---|---|---|---|
| failed | outcome=failed | high | evidence / high | `provider:event_type` | delivery |
| signature_invalid | reject record (signature=invalid) | medium | evidence / high | provider | delivery |
| unverified | finished, signature=not_checked (verify never called) | high | evidence / high | provider | delivery |
| double_processed | ≥2 distinct deliveries of one VERIFIED event ended processed | high | evidence / high | `provider:event_type` | event |
| incomplete | no outcome, not invalid, age > provider deadline + grace | high | **hypothesis** (crash/timeout OR lost telemetry) / medium, **low** if sdk_health shows drops | `provider:event_type` | delivery |
| slow | client duration ≥ ratio × DOCUMENTED provider timeout | low | evidence / medium (client-reported) | provider | delivery |
| env_mismatch | payload livemode ≠ key env (flag from ingest) | high | evidence / high | provider | delivery |
| payment_not_applied (P2.4) | processed delivery of a trusted event whose steps do not satisfy the enabled expected-step rule, and no other delivery of that event does | high | evidence / high | `provider:event_type` | event |
| email_status_not_applied (P2.7) | same as payment_not_applied, for provider `resend` (rule step `email_status_update`) | high | evidence / high | `resend:event_type` | event |
| env_var_missing (P2.5) | latest `config` report shows the name as not set (state job, queue `config`) | high | evidence / high | the variable name | none (name + stretch start) |
| outbound_no_timeout / _timeout / _http_error / _slow | ctx.fetch summary: no timeout set / outcome timeout / http_error / ok but ≥ OUTBOUND_SLOW_MS | low / medium / medium / low | evidence / high | host | delivery+host |

Not detected (spec lists only the four outbound kinds): call outcomes `network`, `aborted`. A handler that dies from them already shows as `failed`.

## Provider table (never guessed; `verifiedOn` 2026-12-10)
- github: 10 s (docs: "respond with a 2XX response within 10 seconds").
- resend: 30 s — Resend delivers through Svix; figure is Svix's. Resend publishes none of its own.
- stripe: **no documented number** → `null`: `slow` never fires; `incomplete` uses `INCOMPLETE_DEFAULT_DEADLINE_MS`.
- custom:*: `null`.
- Incomplete deadline = documented timeout × `INCOMPLETE_TIMEOUT_MULTIPLIER` (3) else default (300 s), **+ `INCOMPLETE_GRACE_MS`** (60 s). → github 90 s, resend 150 s, stripe/custom 360 s. These multipliers/grace are OUR config (not provider facts).

## Incidents
- One live (open|acknowledged) incident per `(environment, kind, subject_key)` — partial unique index. Evidence = `incident_links`, unique per `(environment, kind, link_key)`: counters move only on first link insert → replays never recount or reopen.
- Recurrence after resolve → new incident, `previous_incident_id`. Severity only escalates. `last_evidence` = latest by SERVER receive time (I13).
- Opening enqueues `alert` job `{incident_id, transition: opened}` in the same tx; resolve (auto or manual) enqueues `resolved`. Consumer = P1.6 (jobs wait pending until then).
- **Auto-resolve: `failed` and `incomplete` only** (plus `payment_not_applied`, which has its own rule-aware resolve: docs/expected-steps.md). Resolves when every link is satisfied: link has a trusted event → ≥1 distinct non-synthetic, signature-valid delivery of it with outcome=processed; `incomplete` → also when its delivery finished. All other kinds are manual-only (a later "processed" does not repair a forged call, a double charge or a missing timeout). *Interpretation of the spec line "every event that opened it later reaches processed" — confirm.*
- A failed/incomplete finding whose event already has a processed valid delivery when detection runs is NOT opened (recovered before we looked) → outcome does not depend on job timing.
- Locks (tx advisory, fixed order): delivery → event; the event lock makes record-finding and auto-resolve of two jobs on one event serialize (tested: 90 interleavings + 30 real races).
- Manual `acknowledgeIncident` / `resolveIncident` (user ctx, RLS owner-only, not owned → not_found). Conditional UPDATE: only the winner of auto-vs-manual enqueues the recovery alert. HTTP routes = P1.9.

## Jobs
- Claim: `FOR UPDATE SKIP LOCKED`, `attempts++` at claim, new `lease_id` (fencing) — complete/fail/extend/release must present it; a worker that lost its lease changes nothing.
- Expired lease → `reclaimExpired` → pending (or dead when attempts exhausted: poison jobs that kill workers still dead-letter).
- Failure: PermanentError → dead at once; anything else → full-jitter backoff `rand × min(cap, base×2^(n-1))` until `max_attempts`, then dead. `last_error` scrubbed + ≤500 chars.
- A newer pending job with the same `dedupe_key` supersedes a failing/expired one (state-based handlers) → old one `done`.
- Handlers idempotent: effects commit in their own tx, `complete` is separate; crash between = rerun (tested).
- Runner: per-queue concurrency cap, lease heartbeat every lease/3, graceful stop (no new claims, wait in-flight ≤ SHUTDOWN_TIMEOUT_MS, then abort + leave lease to expire; unstarted claims released without burning an attempt).
- Sweeper (in the worker process, not a queued job): per provider group, bounded `SWEEP_BATCH × SWEEP_MAX_BATCHES`, window `SWEEP_MAX_AGE_MS`; same `processDelivery` path as the detect job; idempotent.
- Internal CLI (direct DB as worker_core): `pnpm --filter @signal/worker jobs dead` · `jobs replay <job-id>` (replay → pending, attempts reset; refuses if same dedupe_key already pending).
- Roles: `worker_core` handlers run in a project ctx (`app.project_id` = job's project): incidents/links read+write and delivery_calls/events/sdk_health reads are bound to it. Cross-project (read only): `jobs` (queue), `deliveries` + `incident_links` (sweeper scan). No DELETE anywhere (retention = P1.10). `api` has no job read/update.
