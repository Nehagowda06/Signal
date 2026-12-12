# Event/delivery model — P1.3 (IMPLEMENTED 2026-12-10: migration 1765360400000, packages/db/src/ingest.ts, apps/api/src/routes/ingest.ts)

Rules it must satisfy: I4 dedupe by constraint · I5 trust · I6 order-independent merge · I7 two-phase · I13 server time.

## Entities
- **delivery** = one handler run. Row key `(environment_id, delivery_id)` (delivery_id = SDK UUID). One table, also holds rejections (`signature=invalid`, no event link).
- **event** = provider event. Row key `(environment_id, provider, event_id, trust)`; trust=`verified` only. Created/linked ONLY from a delivery whose `signature=valid`. Invalid sig → no event row, no merge, event_id from that record ignored (forged id can't touch a real event).
- **config_reports** (P2.5) = per `(environment_id, name)` environment-variable NAME present/missing, latest by server time; not tied to a delivery (docs/edge-and-env.md).
- **sdk_health** = per `(environment_id, sdk_instance)` counters (dropped, retried, last_error_code). Not tied to a delivery.
- Server-set: `first_received_at`, `last_received_at` (UTC, `now()` in the commit tx). Client `started_at`/`duration_ms` = untrusted: bound-checked (start within [-24h,+5m] of server time else null+flag), display only, never ordering/detection (I13).

## Records = patches to one delivery (any subset of fields)
| kind | carries | notes |
|---|---|---|
| start | delivery_id, provider, started_at, sdk{version,runtime,instance}, release, deploy_env, synthetic | |
| verified | delivery_id, provider, signature=valid, event_id, event_type, livemode, object_type, object_id, provider_created?, api_version? | only way to link an event |
| reject | delivery_id, provider, signature=invalid, reason code | no event_id accepted |
| finish | delivery_id, provider, outcome, http_status_returned, duration_ms, error{code,class,message≤500 scrubbed}, steps[≤20] | self-sufficient (works if start lost/late) |
| call | delivery_id, seq, outbound summary (host only, status, ms, timeout_set, outcome) | union by seq |
| sdk_health | sdk_instance, dropped, retried, last_error_code | per-instance, not per-delivery |

## Merge (field-wise, commutative + idempotent → I6)
- Absent field never overwrites. Same record re-applied = no-op. Telemetry retry (same delivery_id) = same row.
- Identity fields (provider, event_id, event_type, livemode, object_*, provider_created_at, api_version; the last two are the sender's claim, never ordered by): equal → keep; null→value → set; **conflict → smallest value wins, `conflict=true`** (deterministic, not arrival-based).
- `signature`: rank invalid > valid > not_checked (highest wins). `outcome`: rank failed > processed > skipped_duplicate > none (highest wins; conflict flagged). `synthetic`: true wins.
- finish payload (status, duration, error, steps) comes from the winning-outcome finish record; tie → smallest canonical JSON. `calls`: union by seq, first value per seq by same tie rule.
- Counters (event counts, stats) change only when the delivery row is first inserted (`ON CONFLICT DO NOTHING RETURNING`, I4). Event row: atomic upsert in same tx.
- Property test: any permutation (and duplication) of the same records ⇒ identical merged fields. Excluded from equality: `first/last_received_at` (arrival-dependent by nature).

## Derived delivery state (computed; only `incomplete` is time-based, via sweeper)
`none-yet` → record arrives → **in_progress** (no outcome) → finish → **processed | failed | skipped_duplicate**.
in_progress + `now - first_received_at > deadline(provider)+grace` → **incomplete** (label *Hypothesis*: crash/timeout OR lost telemetry; lower confidence if sdk_health shows drops). A later finish overrides incomplete (outcome beats absence). reject → **rejected**. outcome set but signature never verified → **unverified** (security finding).
| from | record | to |
|---|---|---|
| in_progress | finish(outcome) | outcome state |
| incomplete | finish(outcome) | outcome state (flag cleared) |
| any | reject | rejected (signature rank) |
| processed | finish(failed) | failed (rank; conflict flagged) |

## Event-level derived
`n_deliveries`, `n_processed` = deliveries with outcome=processed (distinct delivery_id, non-synthetic, trust=verified).
- **double_processed** ⇔ `n_processed ≥ 2` → incident (bad). Order-independent.
- **skipped_duplicate** = handler dedupe worked (good, never an incident).
- **retry** = delivery whose earlier delivery of the same event (ordered by `first_received_at`, tie delivery_id) was not processed. **duplicate** = delivery after a processed one or overlapping in time. Info labels only; they do not drive incidents.
- event status: processed (n_processed ≥1) · failed (all terminal, none processed) · pending/incomplete otherwise.

## Limits/visibility (I14)
Unknown fields stripped + counted. `(provider,event_type)` ≤200/project → `__other` (counted). Quota → 429, dashboard banner. Dropped/over-quota counts exposed, never silent.

## Decisions (user, 2026-12-10)
1. `sdk.instance` (per-process UUID) added to the allowlist: YES.
2. Conflicts: deterministic rank / smallest value + `conflict` flag. Never drop telemetry.
3. Rejections live in the deliveries table (one merge path, one retention rule).
4. Incomplete deadline per provider = config table, filled from provider docs in P1.5 (never guessed).

## As built (deltas from the draft above)
- **Providers** (allowlist): `stripe | resend | github | custom:<slug>`. Every record kind except `sdk_health` and `config` upserts the delivery row (carries provider), so calls can never orphan.
- **Event row is derived**: recomputed from `deliveries WHERE signature='valid'` under a per-event advisory lock, in sorted key order; none left → row deleted. So `verified`+`reject` on one delivery ⇒ `invalid` wins and no event, in any order. Old AND new event keys of a touched delivery are refreshed (event_id conflict resolution stays order-free).
- **Finish tie-break** = smaller `finish_canon` (sha256 of canonical JSON of the finish payload; error.message scrubbed first). `delivery_calls`: union by seq, smaller `canon` wins, `conflict` flag per call.
- **Conflict flag** = any two records disagree on provider/event_id/event_type/livemode/object_*/outcome. Order-free (stored value is always one of the set).
- **env_mismatch** recomputed from merged livemode vs key env kind. Data stays in the key's environment (I2).
- **Client time**: `started_at` kept only if within [-24h, +5m] of server receive time, else null + `clock_suspect` (I13).
- **Ingest status**: 202 only after commit, body `{accepted, rejected, results[{index,status,code?}]}`; envelope bad/empty/>25/non-JSON → 400; all records invalid → 422; body >64KB → 413; quota → 429 + Retry-After (to UTC midnight), batch atomic; rate limit → 429; pool queue > `INGEST_MAX_DB_WAITING` → 503 + Retry-After; DB transient → 503. One identical 401 for every auth failure.
- **Quota**: counts NEW deliveries per project per UTC day (`daily_usage`); replay of stored deliveries never counts. Hit recorded in its own tx (`quota_hits`).
- **Known order-dependence (documented exception, I14)**: event-type cardinality cap (200/project) — WHICH types fit under the cap depends on arrival; overflow → `__other`, counted in `daily_usage.event_type_overflow`.
- **Outbox**: minimal `jobs` table; one pending `detect` job per touched delivery (partial unique index dedupe), enqueued in the ingest tx. `api` role: INSERT + column-SELECT (queue, dedupe_key, status) only. Leasing/workers/worker policies = P1.5.
- **Lock order** (deadlock-free by construction): event-types advisory lock → deliveries by id → events by key → calls → sdk_health → jobs → daily_usage.
- Not covered yet (later milestones): incomplete sweeper + per-provider deadlines (P1.5), detectors/incidents (P1.5), retention (P1.10), purge (P1.10).
- **SDK (P1.4) behavior that shapes records:** verify success → `verified` record (identity from verifier result; first value wins, `ctx.meta` only fills gaps); verify throw → `reject` record and NO `finish` (stays rejected); no verify → neither `verified` nor signature claim (`not_checked`); status ≥ 400 returned → `failed` (`http_<status>`); `start` carries `sdk.instance` (per createMonitor), `sdk_health` counters are cumulative per instance (server merges by GREATEST).
