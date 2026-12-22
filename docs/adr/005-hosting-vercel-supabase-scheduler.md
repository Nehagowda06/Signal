# ADR 005: pre-release hosting on Vercel, woken by Supabase's scheduler
Status: PROPOSED 2026-12-15 (user asked for the pick; build on a branch, no deploy until user OK). Amends ADR 001 "api+worker host deferred".
- Goal: 0 cost, no card, no sleeping, no domain, 2 to 10 invited testers, Supabase kept, behaviour kept.
- Pick: API + core worker + monitor each a Vercel Node function (3 projects, one repo). Supabase `pg_cron` + `pg_net` POST to the two worker addresses about once a minute. Plain Node, so safeFetch (address pinning) and every other check stay as built.
- Rejected: Cloudflare Workers (no `servername`/`lookup` on https → safeFetch cannot pin; no `new Function` → Fastify router; ~13 routes rewritten); Supabase Edge Functions (same rewrite class); Deno Deploy (sunset April 2027 per its docs); Netlify (scheduled runs capped 30 s); Render free (sleeps; workers not free).
- Roles stay split: one project each for api / worker_core / worker_monitor, each with only its own database URL.
- Cost of the pick: Vercel Hobby is "personal or non-commercial use" and may disable a project without notice; a paid host is the planned move (same code). Work happens once a minute: alerts and incidents can lag up to about a minute. Free-plan monitor load: about 5-minute intervals for 30 monitors, not 1-minute.
- Limits that hold: tick endpoint needs a 32+ character bearer secret and fails closed (503 without one); ticks may overlap or be missed (leases + idempotent upkeep). No network egress filter (same as the PC today); safeFetch is layer 1 only.
- Not changed: tables, queue, detectors, alerts, SDK. Per-IP rate limits read the one hop Vercel writes (serverless entry only); limits are per instance (see docs/hosting-vercel.md).
- Undo: delete the 3 projects and `select cron.unschedule(...)` the two jobs; nothing else depends on them.
