# Pre-release hosting: Vercel + Supabase scheduler

Decision and limits: `docs/adr/005-hosting-vercel-supabase-scheduler.md`. Free, no card, no domain. Test data only. Not the production design.

```
browser ─► dashboard (Vercel project "signal", exists)
              │ calls
              ▼
          signal-api (Vercel)  ──┐
Supabase pg_cron (every minute)  │ reads/writes
   ├─ POST ► signal-worker  (Vercel, tick) ──┼──► Supabase Postgres (3 roles)
   └─ POST ► signal-monitor (Vercel, tick) ──┘        └─► customer URLs (safeFetch only)
```

## What runs where
| Piece | Vercel project | Root Directory | Database role | Extra |
|---|---|---|---|---|
| API | `signal-api` | `deploy/vercel/api` | `api` | all routes, same code as `pnpm local:api` |
| Core worker | `signal-worker` | `deploy/vercel/worker` | `worker_core` | tick: jobs, sweep, upkeep, mail |
| Monitor | `signal-monitor` | `deploy/vercel/monitor` | `worker_monitor` | tick: due checks; only deployment that fetches customer URLs |

A tick = claim due work with leases, run it, upkeep, heartbeat, return. Missed or overlapping ticks only delay work (leases expire, upkeep is idempotent).

## Settings per project (names only; the owner types the values)
Use the pooler address (IPv4, transaction mode, port 6543) for every database URL; the free direct address is IPv6 only. Role URL form: `postgres://<role>.<project-ref>:<password>@<pooler-host>:6543/postgres`.

All three: `APP_ENV=staging`, `DB_ALLOWED_HOSTS=<pooler host>`, `DB_POOL_MAX=2`, `LOG_LEVEL=info`.
- **API:** `DATABASE_URL`, `SUPABASE_URL`, `DASHBOARD_ORIGINS` (the dashboard's https address, exactly), `ALERT_TOKEN_SECRET`.
- **Worker:** `WORKER_DATABASE_URL`, `TICK_SECRET` (32+ random characters), `ALERT_TOKEN_SECRET` (same value as the API), `EMAIL_FROM`, `PUBLIC_API_URL` (the API project's address), `DASHBOARD_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (Gmail app password), optional `SMTP_TLS` (default starttls = 587).
- **Monitor:** `MONITOR_DATABASE_URL`, `TICK_SECRET` (its own, different value), `MONITOR_MAX_REDIRECTS` etc. keep defaults.
- **Dashboard project (`signal`):** `VITE_API_BASE_URL` = the API project's address, no trailing slash. Redeploy once.

`APP_ENV=staging` (not production) on purpose: this is a pre-release test on the test Supabase project; production would also demand the service-role key and an abuse-contact address. Account deletion therefore keeps the sign-in record until those are set.

## Scheduler (run once in the Supabase SQL editor, by the owner: it holds the two tick secrets)
```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('signal-tick-worker', '* * * * *', $$
  select net.http_post(
    url := 'https://<WORKER-PROJECT-ADDRESS>/api',
    headers := jsonb_build_object('Authorization', 'Bearer <WORKER TICK_SECRET>', 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000);
$$);

select cron.schedule('signal-tick-monitor', '* * * * *', $$
  select net.http_post(
    url := 'https://<MONITOR-PROJECT-ADDRESS>/api',
    headers := jsonb_build_object('Authorization', 'Bearer <MONITOR TICK_SECRET>', 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000);
$$);
```
Look: `select jobid, jobname, schedule from cron.job;` · answers: `select status_code, created from net._http_response order by created desc limit 5;` (kept 6 hours) · stop: `select cron.unschedule('signal-tick-worker');`. The secrets sit in `cron.job` (database owner only): rotate by re-running `cron.schedule` with the same name.

pg_cron never clears its own run history (two jobs a minute, about 1.5 MB a day). Add once:

```sql
select cron.schedule('signal-cron-history-cleanup', '17 3 * * *', $$delete from cron.job_run_details where coalesce(end_time, start_time) < now() - interval '7 days'$$);
```

## Check it works
1. `https://<API address>/healthz` → `{"status":"ok"}`; `/readyz` → `{"status":"ready"}` once the first worker tick has written its heartbeat.
2. Worker tick by hand (needs the secret, keep it out of shell history): `POST https://<WORKER address>/api` with `Authorization: Bearer <secret>` → 200 `{rounds, jobsStarted, …}`; without it → 401.
3. Sign in on the dashboard: project list loads.

## How it is built
- Vercel's own TypeScript build refuses our extensionless imports (first deploy failed on this). Each project instead runs `node ../../../scripts/vercel-bundle.mjs <api|worker|monitor>` (esbuild, a build-only dependency already in the lockfile via tsx): one bundled file per function, written as Vercel Build Output (`.vercel/output`, git-ignored). Every path goes to the one function.
- Checked locally: all three bundles load; the API bundle answers `/healthz` 200, `/readyz` 503 with no database, unknown paths 404. Not yet seen on Vercel: that the function sees the original path.

## Known limits
- Detection, alerts and monitor checks run about once a minute; a monitor's interval rounds up to the next tick.
- Per-IP limits (`req.ip`) use the address Vercel writes into `X-Forwarded-For` (the serverless entry believes that one hop; Vercel replaces anything the caller sent). Limits are per instance, not shared.
- Free Supabase pauses a project after a week with no activity: keep using it (or the testers do).
- Vercel Hobby: non-commercial, may be disabled without notice; when real users arrive, move to a paid host (same code, no rewrite).
- No network egress filter. safeFetch (address pinning, private ranges refused) is the only layer.
- Not run yet: the pre-launch gate (`docs/preprod-gate.md`).
