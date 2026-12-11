# Signal in a Supabase Edge Function

So far (P2.1): a runtime proof only. The Stripe handler comes with P2.2 and P2.8.
`proof-npm` and `proof-file` check **no signature**: do not copy them as webhook handlers.

| Function | How it imports the SDK |
|---|---|
| `proof-npm` | `npm:@signal-sdk/monitor@0.1.0`. **The package is not published yet**: this works only against the test registry |
| `proof-file` | `./signal-sdk.js`, the single-file build copied next to the function (not committed) |

Settings the function reads: `SIGNAL_API_KEY`, `SIGNAL_INGEST_URL` (`https`; plain `http` only for localhost).

## Two things that silently break it
- **`verify_jwt = false`** for webhook functions (`supabase/config.toml`): otherwise the gateway answers 401 and your code never runs.
- **Local testing needs `[edge_runtime] policy = "per_worker"`.** With `oneshot`, requests succeed but nothing reaches Signal.

## Check it
- Plain Deno, both import paths, real ingest API (CI job `edge`): `DENO_BIN=<path to deno> pnpm test:edge`
- Real Supabase Edge runtime, local only (Docker + Supabase CLI): `SUPABASE_BIN=<path to supabase> pnpm smoke:edge`

## Measured (2026-12-11, local runtime v1.81.0, CLI 3.6.0, Windows 11 + Docker)
| | |
|---|---|
| Bundle, single file | 8.5 KB gzip |
| First request to a new worker, median of 5, three runs | without SDK 44–66 ms · with SDK 58–78 ms |
| Warm request, median | 10–15 ms |

Local numbers only: not measured on hosted Supabase. The SDK reports its runtime as `deno` there too.
