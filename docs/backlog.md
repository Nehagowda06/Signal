# Backlog — deferred from Phase 01 (ADR 003). Nothing here is built.

| Item | When | Done means |
|---|---|---|
| P1.0 `migrator` DB role | Deployment, before real customer data | Non-superuser role owns schema + runs migrations; ownership move rehearsed on a copy; zero→head and fixture→head pass as that role (including a data backfill on a FORCE RLS table) |
| P1.8 `SIG_MODE_MISMATCH` | Phase 02 planning: build or drop | Code produced only from evidence that separates test-vs-live from other wrong secrets; no body read, no stored secret. No such evidence → drop from the spec |

Other deploy-time work (secrets, Supabase migrations, egress firewall): docs/STATUS.md, docs/operations.md.
