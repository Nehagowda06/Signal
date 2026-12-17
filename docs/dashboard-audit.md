# Dashboard audit

Date: 2026-12-17. Scope: signed-in dashboard (`src/pages`, `src/components`, `src/lib`). Method: read the code at main `abee5fc`. Nothing here was clicked through in a browser. File:line points at the code.

Tags: **Evidence** = read in the code. **Check** = needs a person to confirm.

## Status (2026-12-17)

Fixed on branch `p2/audit-cleanup` (not pushed): A1, A2, A3, A4, A5, A7, A14, B6, B13, B15. Earlier and already live: B1, B2, B3 (PRs #35 to #37). Fixed on `p2/placeholder-texts` (same stack): B4, B5.

- A1: the "OPEN INCIDENTS" metric became "API CHECKS UP" (up, down, not checked yet).
- A2, A4: the "TEST ENVIRONMENT / LAST EVENT" strip is gone; the Test/Live buttons in the Settings heading are gone. Environment is now in the top-bar switch and the page eyebrow.
- A3: on the Overview page the banners no longer fetch the overview a second time; the page shows the quota warnings from its own request.
- A5: the sidebar status box is gone.
- A7: the "PROJECT DIRECTORY" paragraph and the bottom "New application?" band are gone (count and "New project" button stay).
- A14: the reset-filters button uses an X icon.
- B6: the card index and the static TEST/LIVE row are gone.
- B13: unused `CopyButton` and `LinkOut` removed.
- B15: unknown routes are titled "Workspace", not "Project setup".

Left on purpose (a choice for you, or bigger than a cleanup):
- A6 four links to Projects: harmless.
- A8 keys in Setup and Settings, A9 diagnosis card in Setup and Troubleshooting, A10 four forms of the setup instructions, A12 incident text in Events: each is useful where it is. Merging them changes the product flow.
- A11 Help and Documentation: Help is hidden on narrow screens, so the menu link is the only way there.
- A13 Integrations page: removing or merging a page is a product decision.
- B7 "Connected" wording, B8 fixed source list, B9 interval list, B10 defaults and dated guides: work as designed; they need a content or server-limit decision.
- B11 password minimum 8 vs the project rule of 12: check the Supabase Auth setting yourself, then change `authRules` in `src/lib/config.js` to match.
- B12 browser prompt/confirm boxes: needs a new confirm dialog.
- B14 marketing demo panel: outside the dashboard.
- Unused CSS rules for the removed parts are still in `styles.css`.

## A. Redundant: the same thing shown more than one way

| # | Where | What repeats | Suggestion |
|---|---|---|---|
| A1 | Overview ([Overview.jsx](../src/pages/Overview.jsx)) | Open incidents appear 3 times: the "OPEN INCIDENTS" metric, the Verdict banner ("N problems need your attention"), and the "Open problems" panel. | Keep the banner and the panel; drop the metric or fold it into the banner. |
| A2 | Overview | Monitors down appears in the metric footnote and again in the "Endpoint checks" panel. Events appear in the "EVENTS · 24H" metric and the "What just happened" panel. "LAST EVENT x ago" repeats the first row of that panel. | Remove the "LAST EVENT" strip. |
| A3 | Every page ([ProjectBanners.jsx](../src/components/console/ProjectBanners.jsx)) | The banners call `getOverview` again on every navigation, and the Overview page calls it too. Two identical requests on Overview. | Share one overview request. |
| A4 | Environment (Test/Live) | Shown in 5 places: top-bar menu, sidebar status box, page eyebrow (`PROJECT / TEST`), the Overview "TEST ENVIRONMENT" strip, and the Test/Live buttons in the Settings heading. | One switch (top bar) plus the eyebrow. |
| A5 | Project name | Sidebar workspace box, breadcrumb, sidebar status box, page title. | Drop the sidebar status box. |
| A6 | Links to the Projects list | 4 links to the same page: logo, workspace box, "Projects" nav item, breadcrumb. | Fine to keep 2. |
| A7 | Projects page ([Projects.jsx](../src/pages/Projects.jsx)) | Heading subtitle and "PROJECT DIRECTORY" line say the same. "New project" button in the heading and the "New application? Create a project" band do the same thing. Each card has "Open overview" and "Setup". | Remove the band and the directory line. |
| A8 | API keys | Created in Setup step 2 and in Settings > App keys. | Keep both, but link Setup to Settings for revoking. |
| A9 | Webhook diagnosis card ([WebhookDiagnosis.jsx](../src/components/console/WebhookDiagnosis.jsx)) | Rendered in Setup step 3 and again in Troubleshooting. | Show it once; link from the other. |
| A10 | Setup step 2 ([Setup.jsx](../src/pages/Setup.jsx)) | The same instructions in four forms: the AI prompt, the step-by-step builder guide, "Technical notes", and the code. Step 1 also asks what you built with, which only changes this text. | Prompt first; fold the rest into one "More details". |
| A11 | Help links | "Help" button and profile "Documentation" both go to `/docs`. | Drop one. |
| A12 | Incident fix text | The Events inspector repeats the incident explanation and fix prompt that the Incident detail also shows. | Link instead of repeating. |
| A13 | Integrations ([Integrations.jsx](../src/pages/Integrations.jsx)) | 3 cards each with a "Setup guide" link to the same Setup page. The callout repeats Setup. 3 requests for what one could return. | Merge into Setup or Overview. |
| A14 | Events toolbar | The reset button uses the same refresh icon as the Refresh button. | Use a different icon (X). |

## B. Not working, just there, or hardcoded

| # | Where | Finding | Tag |
|---|---|---|---|
| B1 | Top bar ([Layout.jsx:65](../src/components/Layout.jsx)) | Notifications bell has no action. Nothing happens on click. | Evidence |
| B2 | Profile menu (Layout.jsx:71-75) | "Profile details" and "Plan & billing" are labelled "Preview" and only close the menu. Fallback texts "Workspace user" and "Account preview". | Evidence |
| B3 | Top bar | The search box was a label only (fixed in PR #35) but hid itself at 760px wide and narrower. Help hides there too. | Evidence |
| B4 | Docs page ([MarketingSubpages.jsx:31](../src/pages/MarketingSubpages.jsx)) | Placeholder copy: "...will live here. The workspace currently uses a replaceable preview data source." | Evidence |
| B5 | New project ([marketingIntegrations.js](../src/config/marketingIntegrations.js)) | Internal names leak into the picker: "Workflow A/B/C" and "01/02/03 / PHASE". | Evidence |
| B6 | Projects cards | "PROJECT / 01" is just list position. The "TEST • LIVE" row is the same static text on every card. | Evidence |
| B7 | Integrations | Only Stripe, Resend and GitHub are listed, hardcoded. "Connected" means "any event ever received", not a current healthy state. | Evidence |
| B8 | Events filters | Source dropdown is a fixed list. | Evidence |
| B9 | Monitor form ([Checks.jsx](../src/pages/Checks.jsx)) | Interval choices are fixed in the page (1, 5, 10, 15 min, 1 hour). Not read from the server limits. | Evidence / Check |
| B10 | Setup | Default builder is hardcoded to "lovable". Builder guides carry a fixed "checked 2026-12-12" date and will go stale. Notes per stack are hardcoded text. | Evidence |
| B11 | Auth rules ([config.js](../src/lib/config.js)) | Password minimum is hardcoded as 8 and "must match Supabase". CLAUDE.md says at least 12. | Check the Supabase setting |
| B12 | Settings | Delete project, delete account and revoke key use the browser's own `prompt` / `confirm` boxes. Works, but looks unlike the rest. | Evidence |
| B13 | Shared UI ([UI.jsx](../src/components/UI.jsx)) | `CopyButton` and `LinkOut` are not used anywhere. | Evidence |
| B14 | Marketing home | The "LIVE FLOW · PRODUCTION / PROJECT / ACME_01" panel is a made-up example, not data. Outside the signed-in dashboard. | Evidence |
| B15 | Page title ([Layout.jsx:27](../src/components/Layout.jsx)) | Any route not in the list is titled "Project setup" (the fallback). | Evidence |

## C. Not checked

- Anything that needs a signed-in browser: layout, spacing, mobile widths other than the 760px rule, real data.
- Whether alert emails send from the hosted setup.
- Whether the sidebar scrolls correctly on small screens.
