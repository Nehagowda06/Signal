# Edge wrapper and environment check (P2.5 as built)

Code: SDK `packages/sdk/src/monitor.ts` (`edge`, `requireEnv`), record `configRecord` in `packages/shared/src/ingest.ts`, merge `applyBatch` step 4b in `packages/db/src/ingest.ts`, incidents `packages/db/src/config-reports.ts`, queue `config` in `apps/worker/src/handlers.ts`, migration `1765361600000_config_reports`.

## monitor.edge({provider}, (request, ctx, ...rest) => Response)
Decided 2026-12-12 (user): a Request-first form of `webhook()`, same engine and same records, for `Deno.serve` / `serve`. Returns `(request, ...rest) => Promise<Response>`.
- The Response is returned as the same object; its status is recorded (≥ 400 = failed delivery).
- An uncaught throw or rejection is recorded as a failed delivery and the ORIGINAL value is rethrown (the platform still answers 500).
- The request body is never read or cloned. Killed mid-run: the early `start` (after `earlyStartMs`) is already sent; no `finish` → the sweeper opens `incomplete` (existing P1.5 path).
- Monitor off (no key) or invalid provider: the handler runs, nothing is sent.
- `GET` / `HEAD` / `OPTIONS` (first argument is a request with that method): the handler runs, nothing is sent (2026-12-13; our own endpoint probe is a GET and must not raise `signature_invalid`, I11). A provider that delivers by GET would not be monitored.

## monitor.requireEnv(names, getter?) → missing names
Call once when the function starts. `getter` = `(n) => Deno.env.get(n)` (or the `getEnv` option). Missing = undefined or empty. Reports NAMES only: the value is tested and dropped inside the SDK. A name whose getter throws (no permission) is not judged. At most 50 valid names per call (`[A-Za-z_][A-Za-z0-9_]{0,99}`). Never throws; with ingest down it still returns the missing names.

## Server
- Ingest record `config {sdk_instance, checked[], missing[]}` (`missing` ⊆ `checked`; unknown fields stripped). Merged into `config_reports` (one row per environment + name; latest report wins by SERVER time; ≤ 200 names per environment, extra new names dropped and counted as `config_name_overflow`). A state job on queue `config` (deduped while pending) runs after commit of the same tx (outbox).
- Incident `env_var_missing` (high, evidence, live alert ON, test OFF): one per variable name. Link key = name + start of the missing stretch: repeated reports of one stretch are replays, a later stretch opens a new incident. A report that shows the name set auto-resolves it (one recovery alert). A manual resolve during a stretch is not reopened by that stretch.
- Fix code `ENV_VAR_MISSING` (hypotheses: never set for this environment, name differs, wrong project, empty). Supabase wording checked against the current docs 2026-12-12: secrets via dashboard or CLI, `SUPABASE_` names are provided by the platform and cannot be set by the user.
- `config_reports`: api (ingest ctx) select/insert/update own project only, no delete; worker_core select only; no dashboard read yet.

## Limits
- Latest report wins: two functions that check the SAME name with different results flip the state each time they start.
- A function that never runs again leaves its incident open (resolve it by hand); names that stop being checked keep their last state.
- No dashboard view of the checked names yet; the incident shows in the incidents list.
