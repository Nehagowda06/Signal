# Expected-step rules (P2.4 as built)

Code: vocabulary `packages/shared/src/step-rules.ts`, repo + rule semantics `packages/db/src/step-rules.ts`, detector `stepMissing` in `apps/worker/src/detectors/`, wiring `apps/worker/src/process.ts`, API `apps/api/src/routes/step-rules.ts`, migration `1765361500000_expected_step_rules`.

## What it catches
A webhook that answers 2xx (outcome `processed`) while the work inside never happened: Stripe paid, subscription not upgraded. The handler reports its steps (`ctx.step`, `ctx.db`); a rule says which steps a processed delivery of an event type must report as ok.

## Rule
Per environment, one row per (provider, event type): `steps` = all must be ok, `any_of` = at least one must be ok (when not empty), `enabled`, `source` (`auto` | `user`). Event type is exact or a family `prefix.*` (`customer.subscription.*` matches `customer.subscription.updated`, never `customer.subscription`). An exact row beats a family; a disabled exact row overrides a family. At most 50 rows per environment (API), 10 names per list, names `[a-z0-9_.:-]{1,64}`.

## Off until switched on (an unannotated handler never alarms)
- **auto:** the first processed, verified, non-synthetic delivery of an event type that reports a starter step name (ok or failed) adds an enabled `auto` rule (idempotent, race-safe; never replaces a user row; a disabled row is not re-added).
- **user:** `POST /v1/projects/{id}/environments/{env}/step-rules` creates or replaces a rule (becomes `user`). To keep one off, send `enabled=false`; `DELETE` restores the default (a starter name seen again adds an `auto` rule).
- Starter names (user-approved 2026-12-11; pasted into customer code, do not rename): `apply_payment` ← checkout.session.completed, invoice.paid · `sync_subscription` ← customer.subscription.created/updated · `revoke_access` ← customer.subscription.deleted · `apply_refund` ← charge.refunded · `flag_payment_failed` ← invoice.payment_failed. `payment_intent.succeeded`: no default (many apps legitimately do nothing).

## Detection (kind `payment_not_applied`, high, evidence; provider `resend` → `email_status_not_applied`, see docs/resend.md)
Fires for a processed delivery of a TRUSTED event (valid signature) when its steps do not satisfy the rule AND no other processed valid delivery of the same event does (so arrival order does not matter). Not for unverified, failed, duplicate (`skipped_duplicate`) or synthetic deliveries. One link per event (`e:provider:event_id`): a retry that fails the same way is a replay. Subject `provider:event_type` → one incident for many events. Evidence = required / missing / reported steps (+ failed step and its code); step names are scrubbed again before display.

## Recovery
When an event gets a processed delivery that satisfies its rule, incidents of that subject linked to it resolve automatically only if EVERY linked event has recovered (one conditional UPDATE; one recovery alert). Not in `AUTO_RESOLVE_KINDS`: the generic rule ("any processed delivery") would resolve it at once. A disabled or deleted rule leaves an open incident for the user to resolve.

## Guidance
`PROC_STEP_MISSING` (hypotheses: early return, swallowed error, renamed step, event needs no action). When the failed step is a `ctx.db` step the more specific `PROC_DB_ERROR` / `PROC_DB_ZERO_ROWS` guidance is used.

## One definition
"Delivery satisfies rule" exists once, as SQL (`STEPS_SATISFY`). The family match exists in SQL (`loadStepRule`) and TS (`stepRuleMatches`, used by tests and the UI later); tests pin both to a plain reference on random inputs.

## Limits (not built)
- Rules apply from when they exist: earlier deliveries are not re-judged.
- A rule edited while an incident is open: the incident resolves against the rule as it is then.
- UI: Settings → "Expected steps" (card 05, existing tokens/components, no new page): list with on/off switch and delete, add form (source, event type or `prefix.*`, required steps, at-least-one-of). A switch or add makes the rule a `user` rule. Names are comma/space separated and checked in the browser with the same patterns as the server (a test pins them); the server validates again. Rendered as text only.
