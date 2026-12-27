# UI deviations (P1.9 wiring)

Marketing pages, auth layout, shell and design tokens are unchanged. Signed-in views changed where the preview showed data the product does not have.

## Removed

| Removed | Why |
|---|---|
| Preview/mock mode, "skip auth" button, local fixtures | no mock in a production path |
| Request-volume chart, sparklines, flow diagram, region, uptime % | no such data |
| Event replay, CSV export, request/response tabs | not built; payloads are never stored |
| Integration connect/disconnect toggles, `POST /v1/webhook-events` snippet | we hold no provider credentials; that route does not exist |
| Daily summary / severity notification options | not built |
| Project health, incident counts, description on project cards | not returned by the API |
| Hardcoded sidebar counts ("2") | fake numbers |

## Added

| Added | Where |
|---|---|
| Loading, empty and error states (with request id) | every signed-in view |
| Quota banner, "alert not delivered" banner | above every signed-in view |
| Test/Live switch that changes the data shown | top bar, setup, settings |
| Recipients, alert rules, test alert, own activity log | Settings |
| Emailed-code screens: confirm email, forgot password, code → new password (requested 2026-12-13; existing auth card styles, no new CSS) | `/auth/*` |
| Troubleshooting page (approved 2026-12-12) with its sidebar entry; existing settings layout. One selector added so single-column check rows stack (also fixes the diagnosis card) | `/app/troubleshooting` |
| Monitor edit + history | API checks |
| Builder picker, SDK file download, snippet, AI-builder prompt, live verification | Setup |
| "Webhooks not arriving?" diagnosis card (ranked explanations, endpoint check) | Setup, Verify step |
| User guide with FAQ (requested 2026-12-27) in place of the placeholder text; existing colours, fonts, code block and table styles plus a few `docs-*` layout classes. Content: `src/lib/docsContent.js`; its limits and button names are tested against the code | `/docs` |
| "Check your spam folder" text wherever Signal sends an email (requested 2026-12-27), text only | Settings, `/auth/*` |
| Per-builder step-by-step guide (Lovable, Bolt, Claude Code; Supabase projects only), existing styles | Setup, Install step |

## Left as before (not wired, no data behind them)

Search box, notification bell and profile "Preview" entries in the top bar.
