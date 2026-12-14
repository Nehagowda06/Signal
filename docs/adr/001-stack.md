# ADR 001 — Stack (2026-12-10) — Status: ACCEPTED (user 2026-12-10)
Product Signal, slug `signal`. Key `sig_<test|live>_<rand>`. npm scope `@signal-sdk` (org owned 2026-12-14). Email sender "Signal Alerts".
Stack: TS strict, Node LTS, pnpm workspaces, Fastify+zod, Postgres (Supabase), PG queue (SKIP LOCKED, no Redis), vitest+real PG container, pino. SDK zero deps.
Hosts: DB Supabase · frontend Vercel (FRONTEND_DIR=repo root) · api+worker host deferred (no arch impact) · email Resend free via EmailSender interface.
Tenant: app-layer repos + RLS 2nd layer (yes). Service-role key never in frontend. Auth: Supabase Auth email+password; backend verifies JWT, maps sub→users (overrides P1.1 own-auth; CLAUDE.md password/session/CSRF rules N/A). Hosting api+worker deferred to deploy phase; build portable, local dev + Supabase DB.
| Limit (config, default) | Value | | Limit | Value |
|---|---|---|---|---|
| ingest body | 64 KB | | batch records | 25 |
| steps/delivery | 20 | | error msg | 500 chars |
| event_type cardinality/project | 200 | | active keys/env | 2 |
| retention | 30 d | | events/day, projects/user, rate limits | TBD at P1.2/P1.3 |
Change to any line = new ADR.
