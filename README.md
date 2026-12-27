# Signal

**Know when your app fails quietly.** Signal is a reliability monitor for apps built with AI tools such as Lovable, Bolt, v0, Cursor, Claude Code and Replit.

These apps often work in a demo and then fail in production without an error on screen: a customer pays and stays on the free plan, a webhook arrives and the database never changes, an email is delivered and the app never records it. Signal watches what happens **inside** the app, explains the problem in plain words and gives you a prompt your AI builder can use to fix it.

[Open the dashboard](https://signal-api-webhooks.vercel.app) · [User guide and FAQ](https://signal-api-webhooks.vercel.app/docs) · [SDK on npm](https://www.npmjs.com/package/@signal-sdk/monitor)

> Status: test release, free, not for commercial use yet. What is done and what is not: [docs/STATUS.md](docs/STATUS.md).

## What it catches

| Area | Examples |
|---|---|
| Webhooks | Handler failed or never finished, signature check failed or skipped, event processed twice, payment received but not applied |
| Email | Delivery status reported by the provider but not saved by the app |
| Settings | Missing secrets, localhost or preview addresses in production, secrets exposed to the browser, sign-in redirects that do not match |
| API routes | Failing or slow routes, sudden sign-in failures, answers that change shape |
| Outside services | Timeouts, errors, unexpected replies |
| Public addresses | Down, slow, wrong answer, blocked by CORS |

## How it works

```mermaid
flowchart LR
  App["Your app + Signal SDK"] -->|what happened| API["API"]
  API --> DB[("Postgres")]
  DB --> Worker["Worker: finds problems"]
  Monitor["Monitor: visits public addresses"] --> DB
  Worker --> Incident["Incident + fix prompt"]
  Incident --> Mail["Alert email"]
  Incident --> Dashboard["Dashboard"]
```

1. The SDK wraps a webhook handler and reports the result: verified, processed, failed, skipped.
2. The API checks the key, removes secrets and stores the report.
3. The worker looks for problems and opens one incident per problem.
4. You get an email, a plain explanation and a fix prompt.

The SDK is built not to break your app: no runtime dependencies, it never throws into your code, and it never reads the request body.

## Use it in your app

Sign in, create a project and follow the four setup steps. The [user guide](https://signal-api-webhooks.vercel.app/docs) walks through it. For the SDK itself, see [packages/sdk](packages/sdk/README.md).

| Your stack | Example |
|---|---|
| Supabase Edge Functions + Stripe / Resend | [examples/supabase-stripe](examples/supabase-stripe/README.md) |
| Next.js on Vercel + Stripe | [examples/nextjs-stripe](examples/nextjs-stripe/README.md) |
| Express + Stripe / GitHub | [examples/express-stripe](examples/express-stripe/README.md) |

Want to see it catch something? The [demo apps](demos/README.md) have buttons that break on purpose.

## Repository

| Folder | What is in it |
|---|---|
| `src` | Dashboard and public pages (React, Vite) |
| `apps/api` | Receives reports and serves the dashboard (Fastify) |
| `apps/worker` | Finds problems and sends email. The address monitor runs from here as a separate process |
| `packages/sdk` | `@signal-sdk/monitor`, the package customers install |
| `packages/shared` | Rules shared by all parts: names, limits, secret removal |
| `packages/db` | Migrations and all SQL |
| `examples`, `demos` | Example integrations, and demo apps that fail on purpose |
| `docs` | Design notes, decisions and operations |

## Develop

You need Node 22.12 or newer and pnpm. Docker is needed for the database tests and the demo.

```bash
pnpm install
pnpm --filter @signal-sdk/monitor build
pnpm demo   # sign-up to alert email, on a throwaway database
pnpm dev    # dashboard on http://localhost:5173
```

The dashboard needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` to sign in, and `VITE_API_BASE_URL` to load data. Every setting name is in [.env.example](.env.example). To run the API, worker and monitor against your own Supabase project, follow [docs/local-tunnel.md](docs/local-tunnel.md).

| Command | Does |
|---|---|
| `pnpm test` | All tests. Database tests start their own Postgres container |
| `pnpm test:web` | Dashboard tests only |
| `pnpm lint` · `pnpm typecheck` | Code checks |
| `pnpm build` | SDK and dashboard |
| `pnpm migrate` | Applies database migrations |

Work on a branch and open a pull request. Rules for contributors, human or AI: [CLAUDE.md](CLAUDE.md).

## Read more

- [Hosting on Vercel and Supabase](docs/hosting-vercel.md) and [operations](docs/operations.md)
- [How problems are detected](docs/detectors.md), [alerts](docs/alerts.md) and [address checks](docs/monitor.md)
- [Dashboard API](docs/dashboard-api.md) and [OpenAPI file](docs/openapi.json)
- [Testing guide](docs/manual-tests/testers.md) and [decisions](docs/adr)

## Security and data

Signal stores what happened, not what was in it: no webhook bodies, headers, card data or signing secrets. Error text is cleaned in the SDK and again on the server. Projects are separated in the database itself.

Found a security problem? Tell the repository owner privately. Do not open a public issue, and never put a real key in a report.

## License

The SDK in `packages/sdk` is MIT licensed. The rest of the repository has no license yet.
