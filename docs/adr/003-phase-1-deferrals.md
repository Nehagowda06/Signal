# ADR 003 — Phase 01 accepted deferrals (2026-12-11) — Status: ACCEPTED (user 2026-12-11)
Phase 01 closed COMPLETE WITH ACCEPTED DEFERRALS, not fully implemented. One-time exception to "all milestones done" (CLAUDE.md). Both stay `partial`.
## D1 (P1.0): no `migrator` DB role → deferred to deployment
Today: migrations run with the DB admin credential (`MIGRATOR_DATABASE_URL`), which also owns every table. App roles are not owners: tenant isolation at runtime unchanged.
Accepted risk: a leaked migration credential = every tenant's data + schema.
Migration risk (do on live DB = change ownership): move all tables, sequences, functions and `pgmigrations` to the new owner; it needs CREATEROLE + admin on existing roles;
tenant tables FORCE RLS, so an owner without BYPASSRLS makes data backfills silently match 0 rows; `SECURITY DEFINER is_email_suppressed` then runs as the new owner.
Untested: CI and local runs migrate as superuser. Cost grows with every table added. Rehearse on a copy first.
## D2 (P1.8): `SIG_MODE_MISMATCH` not built → deferred to Phase 02 review
Limitation: a test-vs-live secret gives the same verifier error as any wrong secret. SDK never holds the secret, never reads the body; a rejected payload is untrusted.
Detecting it would be a guess (breaks I11). Shown today as `SIG_INVALID`, test-vs-live listed as a possible cause. (`ENV_MODE_MISMATCH` covers verified events only.)
Revisit if a provider integration gives a signal that tells the two apart without the secret or the body.
Outcome (2026-12-13, Phase 02 review): no such signal exists (a `whsec_` secret does not say its mode). Code **dropped from the spec**, per the backlog rule.
