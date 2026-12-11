# Signal 

frontend present as of now

## Run locally

```bash
npm install
npm run dev
```

Open the local Vite URL printed in your terminal. Build with `npm run build`.

## Pages

- `/` — public landing page with animated webhook-to-application flow diagram, product explanation, compact feature cards and a dark event trace illustration.
- `/app` — project overview with metrics, request volume histogram, connection path and recent activity.
- `/app/events` — searchable/filterable event log, activity histogram, event inspector, request/response tabs, simulated replay and CSV export.
- `/app/checks` — API check list, create-check modal, simulated run now, pause/resume controls.
- `/app/incidents` — open/resolved incident views, detail panel and resolve actions.
- `/app/integrations` — provider filters, connection toggles and copyable Node.js / fetch quickstart snippets.
- `/app/settings` — editable project settings, notification toggles, API-key visibility and copy action.

## Frontend-only behaviour

The prototype uses explicitly labelled preview fixtures from `src/lib/data.js` while `VITE_USE_MOCK_DATA=true`. Preview project records, non-secret workflow configuration and notification preferences persist in browser local storage. No credentials, provider secrets, webhook payloads or API keys are stored there. Set `VITE_USE_MOCK_DATA=false` only after the frontend adapters are wired to the real API (see `API_CONTRACT.md`).

`src/lib/apiClient.js` is the shared HTTP boundary and `src/lib/dataSource.js` is the monitoring-data repository boundary. It exposes stable methods for project, events, checks, incidents and integrations. The current adapter returns fixtures by default. Set `VITE_USE_MOCK_DATA=false` and `VITE_API_BASE_URL=/api` when wiring it to the backend. `API_CONTRACT.md` maps these methods to the real routes; payload shapes are in `docs/openapi.json`.

## Design notes

- Brand name and UI are original; Hookdeck is a visual reference, not a copied interface.
- The marketing homepage uses a more expressive flow map; the console is intentionally denser and inspection-led.
- Custom SVG paths, CSS grid/dot textures, provider marks, histograms and motion are implemented in source. No remote stock images are required.
- The design includes reduced-motion support and responsive layouts for mobile/tablet.

## Important implementation caveats

- The quickstart package name and telemetry endpoint are placeholders pending backend/API decisions.
- Customer applications remain responsible for provider signature verification and business processing. Signal records the result explicitly reported by the SDK.
- The API check form is frontend-only. A production check worker must enforce SSRF protection, private/reserved IP blocking, DNS rebinding protection, redirect validation, strict timeouts and response-size limits.
- The UI never embeds a sample API key or personal email. Preview settings are blank by default. Real credentials must be generated server-side and shown once only.

## Validation note

The JSX/JavaScript source was checked with the TypeScript JSX parser and the CSS/JSON/SVG assets were structurally checked. A full Vite production build remains unverified: dependency installation could not complete because the package registry was unavailable in the generation environment. JavaScript modules pass `node --check`; package JSON, relative imports and CSS brace structure were checked. Run `npm install` and `npm run build` locally before deployment.

## Frontend integration seams (Priority 1)

The current project/auth data is intentionally isolated from page components so the preview can be connected to the real API without rewriting the UI:

- `src/lib/authAdapter.js`: replace the preview sign-in, sign-up and sign-out methods with the generated auth API client. Preview auth is development-only; it refuses to create a session in production. `cat-` is rendered only when `import.meta.env.DEV` is true.
- `src/lib/projectRepository.js`: replace the mock project repository with project API calls (`GET /projects`, `POST /projects`, and project selection/detail endpoints). Keep project ownership and authorization on the server.
- `src/config/demoData.js`: central location for preview-only project/user data and product navigation labels. Remove preview records when wiring the API.
- `src/context/AppContext.jsx`: UI state boundary for authenticated user and active project. Replace it with server-backed session/project state as the API contract becomes available.

No API keys, credentials or customer secrets are stored in browser storage. The route guard is only a navigation convenience; backend routes must independently enforce authentication and project authorization.

## Marketing integration seams (Priority 2)

- `src/config/marketingIntegrations.js` is the single registry for public ecosystem logos and supported workflow metadata. Replace this static configuration with a backend/config endpoint when supported workflows become dynamic.
- `src/components/BrandLogo.jsx` renders local inline vector marks. It has no remote asset dependency; replace individual mark definitions with approved brand assets if/when official logo files are added.
- `src/pages/Home.jsx` consumes the ecosystem registry for the homepage logo strip.
- `src/pages/MarketingSubpages.jsx` consumes the same workflow registry for the public Integrations page. Workflow coverage copy and builder labels are presentation metadata, not evidence that a live provider connection has been established.
- The public footer is shared in structure across the marketing pages. Update its route groups in the page components or move them into a navigation config when the public navigation API is introduced.


## Project creation and workflow integration (Priority 3)

The project creation experience is intentionally split into three small decisions: name the project, choose one supported workflow, then review before creating. Workflow definitions and their setup summaries are centralized in `src/config/marketingIntegrations.js`; the creation UI reads from this registry rather than maintaining a second list.

`src/lib/projectRepository.js` is the replacement seam for the preview repository. Replace `listProjects`, `getProject`, and `createProject` with calls to the generated API client. The expected create operation accepts `{ name, workflowId }` and returns the canonical project plus its `test` and `live` environments. The backend must create both environments atomically, derive ownership from the authenticated session, and enforce tenant authorization. The frontend's local IDs and preview records are not production identifiers or authorization evidence.

The project model currently carries `workflowId`, `workflowLabel`, and `environments`. Keep the UI bound to the API response once the backend is connected. Do not create environments from the browser in production. Test and Live are shown as separate environments; no provider secrets are requested during project creation.

The workspace shell footer has been removed. The marketing-site footer remains on public website pages only.

## Workflow onboarding UI (Priority 4)

The post-selection setup route is `/app/projects/:projectId/setup`. It is a progressive, four-stage experience: connect stack, install monitoring, verify ingestion, and review readiness. Workflow-specific fields and guidance are selected from the project's persisted `workflowId` (`supabase`, `vercel`, or `custom`).

### Backend integration seam

`src/lib/onboardingAdapter.js` is the only onboarding data boundary. Replace its preview methods with calls from the generated OpenAPI client:

- `saveWorkflowConfiguration` → persist non-secret configuration metadata scoped to project and environment.
- `createProjectApiKey` → server-side key creation endpoint. The server must generate a random key, store only its SHA-256 hash, enforce per-environment limits, return the secret once, and never put it in a URL, browser storage, logs, or analytics. The current preview adapter deliberately does **not** fabricate a key.
- `submitTestEvent` → send a real test event and only report success after the ingest endpoint confirms commit/acceptance.
- `runReadinessChecks` → return per-check `pass | fail | unknown` with evidence. Never convert unknown into pass or calculate an overall score in the UI.

The current adapter is intentionally preview-only and does not contact a backend. Workflow form values are held in memory for the preview session; no provider secrets are collected. Replace the illustrative SDK import placeholder with the published SDK package and tested quickstarts before presenting the snippets as executable.

### Scope notes

- Supabase workflow: Edge Function runtime, Stripe raw-body verification, optional Resend, database write outcome reporting, and environment-name checks.
- Vercel workflow: Production/Preview separation, Next.js App Router/Pages Router selection, Stripe raw-body handling, environment scopes, URL, timeout, CORS and declared OAuth consistency checks.
- Custom workflow: Express/Fastify/custom Node selection, route/request tracking, outbound response expectations and GitHub webhook monitoring.
- Readiness rows remain `Unknown` until backend evidence arrives. The UI explicitly states that provider consoles and customer secrets are not inspected.
- NEXT items remain excluded: readiness score, MCP, automatic post-deploy smoke tests, generic payment adapters, and other deferred features.


## Integration-readiness cleanup

- `src/lib/apiClient.js` centralizes base URL, cookie credentials and HTTP error handling. Replace the transport with the generated OpenAPI client here if desired.
- `src/lib/projectRepository.js` uses a versioned preview-only localStorage store for non-secret project metadata; with `VITE_USE_MOCK_DATA=false`, it calls `/projects` and `/projects/:id`. The backend must create Test and Live environments transactionally and enforce tenant ownership.
- `src/lib/settingsAdapter.js` scopes notification settings to the selected project. Preview defaults contain no personal email or credential. The API adapter never retrieves existing key secrets; a newly rotated key is returned once and held only in component memory.
- `src/lib/onboardingAdapter.js` persists only non-secret workflow metadata in preview mode. Real key creation, test-event delivery and readiness checks call explicit API endpoints and never report preview success as a real connection.
- Dashboard and event KPI values are read through `dataSource`; preview fixtures are not rendered as initial values when mock mode is disabled.
- `.env.example` documents the preview/API switch. `API_CONTRACT.md` lists what the frontend must change to use the real API.

### Remaining backend responsibilities

The frontend is not a substitute for server controls. Implement session authentication, CSRF protection where cookie sessions are used, tenant authorization on every project route, atomic environment creation, one-time key generation with hash-only storage, ingest idempotency, SSRF protections for scheduled checks, and evidence-backed readiness checks. The current SDK package/import remains an explicit placeholder until the SDK is published and tested.
