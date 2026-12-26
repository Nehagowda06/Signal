# Demo apps

Three small apps that break on purpose, so Signal has something to show. Test keys only. All on free tiers.

| Folder | Workflow | Runs on | Settings |
|---|---|---|---|
| `supabase-shop` | A: Lovable / Bolt + Supabase + Stripe / Resend | page: Vercel; webhooks: Supabase Edge Function `signal-demo` | Supabase secrets `SIGNAL_API_KEY`, `SIGNAL_INGEST_URL` |
| `vercel-saas` | B: v0 + Vercel + Stripe | Vercel | `SIGNAL_API_KEY`, `SIGNAL_INGEST_URL` |
| `node-bot` | C: Cursor / Claude Code / Replit + Node + GitHub + outside API | Vercel | `SIGNAL_API_KEY`, `SIGNAL_INGEST_URL` |

Deploy on Vercel (free Hobby plan): Add New → Project → this repository → Root Directory = the folder → Framework "Other" → add the two settings → Deploy.

Each button plays the provider (Stripe, Resend, GitHub) inside the app: the events are signed with a secret made from the Signal key, so no provider account is needed. To use real Stripe or GitHub test webhooks with `vercel-saas` or `node-bot`, set `STRIPE_WEBHOOK_SECRET` or `GITHUB_WEBHOOK_SECRET` and point the webhook at `/api/stripe-webhook` or `/api/github-webhook`.

The pages are public: anyone with the address can press the buttons and add demo events to your test environment.
