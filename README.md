# Signal 

frontend present as of now

## Run locally

```bash
pnpm install
pnpm dev:api   # API on its configured port
pnpm dev       # dashboard (Vite)
```

Sign-in needs `VITE_SUPABASE_URL` (the project's API address, `https://<project-ref>.supabase.co`) and `VITE_SUPABASE_PUBLISHABLE_KEY`; project data also needs `VITE_API_BASE_URL`; the API needs `DASHBOARD_ORIGINS` to include the dashboard's origin. All names: `.env.example`. Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`. End-to-end walk through Phase 1: `pnpm demo` (Docker). Operations: docs/operations.md.

## Pages

- `/` and other public pages: landing and product explanation.
- `/app/projects`, `/app/projects/new`, `/app/projects/:id/setup`: create a project and connect an app.
- `/app/overview`, `/app/events`, `/app/checks`, `/app/incidents`, `/app/integrations`, `/app/settings`: live data of the selected project and environment.

See `API_CONTRACT.md` and `docs/ui-deviations.md`.

## Design notes

- Brand name and UI are original; Hookdeck is a visual reference, not a copied interface.
- The marketing homepage uses a more expressive flow map; the console is intentionally denser and inspection-led.
- Custom SVG paths, CSS grid/dot textures, provider marks, histograms and motion are implemented in source. No remote stock images are required.
- The design includes reduced-motion support and responsive layouts for mobile/tablet.

## Notes

- Customer applications remain responsible for provider signature verification and business processing. Signal records the result reported by the SDK.
- Hosting headers: `vercel.json`. The Content-Security-Policy is written into the page at build time.
