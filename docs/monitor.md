# API health monitor + safeFetch (P1.7 as built)

Code: SSRF/URL rules `packages/shared/src/net.ts`; assertions, classes, state machine `packages/shared/src/monitor.ts`; egress `apps/worker/src/monitor/safe-fetch.ts`; runner/scheduler `apps/worker/src/monitor/`; process `apps/worker/src/monitor-main.ts`; repos `packages/db/src/{monitors,monitor-worker}.ts`; routes `apps/api/src/routes/monitors.ts`; migration `1765360700000_monitors.sql` (**not applied to Supabase**).

## Flow
dashboard CRUD (API, JWT) → `monitors` row → **monitor process** claims due rows → safeFetch → judge → `monitor_checks` row + state change + `monitor` job (one tx) → **core worker** `monitor` queue → incident `monitor_down` → `alert` job (P1.6 planner/mail).

Run now (`POST …/monitors/:monitorId/run`, 202): sets `next_run_at = now`, nothing else; the fetch stays in the monitor process. Disabled → 400. Last result younger than `MONITOR_MIN_INTERVAL_S` → 429 (run-now cannot beat the minimum interval). Already due or leased → no-op. Not audited (no config change).

## Monitor config (GET only, MVP)
url, interval (≥ `MONITOR_MIN_INTERVAL_S`, default 60 s), timeout (default 10 s, cap 30 s), expected status (`200` or `[200,299]`, default 2xx), optional latency threshold, ≤10 assertions, fail/recover thresholds (default 2/2), enabled. Quota per project (`MONITORS_PER_PROJECT`, across envs). Bodies are `.strict()`: project/env/state/lease fields cannot be mass-assigned. No customer headers or secrets stored. URL is stored in WHATWG-normalized form: what we vet = what we fetch.
Judging fields (url, status, assertions, thresholds, timeout, latency, enabled) bump `config_version` and reset state: an in-flight result for the old config is dropped (fenced).

## Assertions
`{path, op, value}`. Path = dotted + `[index]`, depth ≤8, own properties only, `__proto__`/`constructor`/`prototype` refused. Ops: eq neq exists absent gt gte lt lte contains type. Own resolver. No regex, no eval, no JSONPath lib. Failed `actual` = scrubbed, ≤200 chars, **untrusted: render as text**.

## Result classes (I11)
| class | meaning | effect |
|---|---|---|
| pass / fail | customer endpoint met / missed expectations (status, latency, assertions, timeout, tls, connect, dns_fail, too_large, bad_json, too_many_redirects) | moves streaks |
| blocked_target | target resolves/points to non-public space | **neutral**, never alerts |
| internal_error | our fault (resolver down, crash, target_busy, DB) | **neutral**, never alerts |

State `unknown → up/down` by consecutive counts; thresholds read from the monitor. Transition writes a `monitor` job in the same tx.

## Scheduling + safety
- Claim: `next_run_at <= now`, `FOR UPDATE SKIP LOCKED`, lease; `next_run_at` moves by interval ±10 % in the same statement → no catch-up burst. Dead worker → lease expires → reaper makes the row due once more (bounded by `MONITOR_MAX_CLAIMS`). Stale result (old lease / config_version / disabled) is dropped.
- Caps: global concurrency, per-target-host concurrency across projects (per-process; shared store deferred), per-project quota, min interval. Host never frees within `MONITOR_HOST_WAIT_MS` → internal `target_busy`.
- Per-monitor advisory lock serializes check recording and incident sync; sync follows the monitor's CURRENT state (order-free). Link key `m:<id>:<state_seq>`.
- Incident `monitor_down`: severity high, evidence-basis, subject = monitor id, alert default ON for live. Recovery = resolve + one recovery alert. Deleting a monitor resolves its incident silently.

## safeFetch (I9, only egress for customer URLs)
1 WHATWG parse; http/https; no userinfo; port ∈ `MONITOR_ALLOWED_PORTS` (default 80,443); host deny list (localhost, *.local, *.internal, metadata names, trailing dot). Validate AFTER parse (decimal/hex/octal IPv4 normalized).
2 Resolve A+AAAA once, address cap; ALL must be public (allow 2000::/3 minus specials; v4-mapped unwrapped), else `blocked_target`. Blocked results padded to min latency (no timing oracle); every reason → same code.
3 Connect to the pinned IP; TLS servername + Host = original name. No second resolution (rebinding).
4 Manual redirects ≤ `MONITOR_MAX_REDIRECTS` (3), each hop re-validated, no https→http.
5 Phase timeouts (DNS, connect, TLS, first byte) + total deadline. `Accept-Encoding: identity`, no decoding (no zip bomb), body cap 256 KB (`too_large`).
6 Fixed headers, UA `signal-monitor/1 (+abuse-url)`, no cookies/auth. Coarse error codes only; resolver/internal text never leaves.
Resolver down/timeout/refused → `dns_unavailable` (ours → internal_error). NXDOMAIN/SERVFAIL → `dns_fail` (customer).
Test seams: `allowPrivate` (config `ALLOW_PRIVATE_TARGETS`, **refused when APP_ENV=production**), injected resolver/CA. ESLint: `http`/`https`/`dns` only importable in safeFetch.

## DB privileges
`worker_monitor`: SELECT monitors, column UPDATE (result/lease columns), INSERT `monitor_checks` and INSERT `jobs` (queue `monitor` only) in project ctx. No incidents, no alerts, no recipients, no other jobs. `worker_core`: SELECT own-project `monitors` row only (state facts), then the existing P1.5 incident/alert paths. `api`: owner policies on `monitors` (CRUD), SELECT `monitor_checks`. FORCE RLS on both tables. The cross-project claim/update by `worker_monitor` (`USING true`) is bounded by column grants + lease/config_version fencing; its result INSERTs require project ctx.

## Not in this milestone
Egress firewall (private + metadata denied at network layer), non-root, no cloud role = deploy-phase controls. gzip decoding (compressed body + assertions → `bad_json`). Dashboard read of checks, check-history retention = P1.9/P1.10. Fix text for `monitor_down`: P1.8 guide (`MON_*` codes, docs/fix-guidance.md).

## Endpoint check (P2.6)
A monitor of kind `endpoint_probe` is a one-GET check used only by the webhook diagnosis. It is not listed here, not counted in the quota or the overview, and never opens an incident. See `docs/diagnosis.md`.
