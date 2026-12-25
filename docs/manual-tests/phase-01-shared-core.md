# Manual tests: Phase 01 (shared core)

> **Which setup:** The steps below were written for running everything on your own PC (`docs/local-tunnel.md`). The hosted setup (`docs/hosting-vercel.md`) is live: dashboard https://signal-api-webhooks.vercel.app, API https://signal-api-iota.vercel.app. When testing the hosted setup, skip the local start commands and no tunnel is needed: use the dashboard address in your browser and set `SIGNAL_INGEST_URL` to the API address.

## Rules
- Test keys and test data only. Never paste a key, password or secret into chat or a file.
- Mark `P` / `F` / `S` (skipped). On `F`: note ID, what you saw, screenshot, API/worker window error. Carry on unless later steps need it.
- After an action, wait ~10 s, press **Refresh**.
- Needs: this PC set up per `docs/local-tunnel.md` steps 1–5 (done 2026-12-14). No tunnel needed for this file.

## Start
```powershell
git pull
```
```powershell
pnpm install
```
```powershell
pnpm --filter @signal-sdk/monitor build
```
One window each:
```powershell
pnpm local:api
```
```powershell
pnpm local:worker
```
```powershell
pnpm local:monitor
```
```powershell
$env:VITE_API_BASE_URL = 'http://127.0.0.1:3001'; pnpm exec vite --host localhost --port 5173 --strictPort
```
Open http://localhost:5173.

## Test sender
Save as `signal-manual.mjs` in the repo root. Delete after testing; do not commit.
```js
import { createMonitor } from './packages/sdk/dist/signal-sdk.mjs';

const [kind = 'ok', id = `evt_manual_${Date.now()}`] = process.argv.slice(2);
const monitor = createMonitor({ getEnv: (name) => process.env[name], delivery: 'await' });
const event = { id, type: 'customer.subscription.created', livemode: kind === 'livemode' };
const saved = { data: [{ id: 'row' }], error: null, status: 200 };

const handle = monitor.webhook({ provider: 'stripe' }, async (ctx) => {
  if (kind === 'badsig') ctx.verify(() => { throw new Error('No signatures found matching the expected signature'); });
  if (kind !== 'unverified') ctx.verify(() => event);
  if (kind === 'hang') { await new Promise((done) => setTimeout(done, 3000)); process.exit(1); }
  if (kind === 'fail') await ctx.step('sync_subscription', async () => { throw new Error('manual test failure'); });
  else if (kind === 'zerorows') ctx.db('sync_subscription', { data: [], error: null, status: 200 }, { expectRows: 1 });
  else if (kind === 'dup') ctx.skippedDuplicate();
  else if (kind !== 'skipstep') ctx.db('sync_subscription', saved, { expectRows: 1 });
});

if (kind === 'ping') console.log(await monitor.ping());
else if (kind === 'test') console.log(await monitor.sendTestEvent());
else {
  if (kind === 'missingenv') console.log('missing:', await monitor.requireEnv(['SIGNAL_MANUAL_SECRET']));
  if (kind === 'envset') console.log('missing:', await monitor.requireEnv(['SIGNAL_MANUAL_SECRET'], () => 'set'));
  await handle().catch((error) => console.log('handler threw (expected for fail/badsig):', error.message));
  console.log('sent', kind, id);
}
await monitor.close();
```
In a new window (test key from step P1-10):
```powershell
$env:SIGNAL_API_KEY = 'PASTE-TEST-KEY'
```
```powershell
$env:SIGNAL_INGEST_URL = 'http://127.0.0.1:3001'
```
Then `node signal-manual.mjs <kind> [event-id]`.

## Account
| ID | Do | Expect | P/F |
|---|---|---|---|
| A1 | Sign up with a new email | Code screen; 6-digit code arrives; code signs you in | PASS |
| A2 | Wrong code | Refused, clear message | PASS |
| A3 | Sign up again with same email | Goes to sign-in, says account exists | PASS |
| A4 | Sign in with wrong password | Refused; does not say if email exists | PASS |
| A5 | Forgot password → code → new password | Signed in; old password no longer works | PASS |
| A6 | Sign out, then open `/app/projects` | Sent to sign-in | PASS |
| A7 | Google / GitHub button (only if shown) | GitHub works; Google redirects to Vercel deployment access-request page | PARTIAL |

## Projects and keys
| ID | Do | Expect | P/F |
|---|---|---|---|
| P1-1 | New project, 1-letter name | Cannot continue | PASS |
| P1-2 | Create a Supabase project | Opens Setup; Test and Live exist | PASS |
| P1-3 | Project name `<img src=x onerror=alert(1)>` | Shown as text, no popup | PASS |
| P1-4 | Settings (profile menu) → rename | New name everywhere | PASS |
| P1-10 | Settings → App keys → create test key | Key shown once | PASS |
| P1-11 | Reload page | Full key gone; only prefix | PASS |
| P1-12 | Create a 2nd, then 3rd key | 3rd refused: two already active | PASS |
| P1-13 | DevTools → Application → storage; check URLs | No key stored or in URL | PASS |
| P1-14 | Revoke a spare key, run `ping` with it | Not `ok: true`; no events accepted | PASS |

**P1-3 result:** The full HTML-like string `<img src=x onerror=alert(1)>` appeared literally as the project name. No JavaScript alert executed.

## Events and incidents
Order matters: E3 before E10/E11.

| ID | Command after `node signal-manual.mjs` | Expect | P/F |
|---|---|---|---|
| E1 | `ping` | `ok: true`; Setup step 3 shows ping received | PASS |
| E2 | `test` | Test event received; no incident | PASS |
| E3 | `ok evt_a` | Events: verified, processed; no incident | PASS |
| E4 | `dup evt_a` | Listed as duplicate handled; no incident | PASS |
| E5 | `ok evt_a` again | "The same event was handled twice" | PASS |
| E6 | `fail evt_b` | "One step of handling a webhook failed" | PASS |
| E7 | `ok evt_b` | E6 incident resolves by itself | PASS |
| E8 | `badsig` | "A webhook failed its security check"; no verified event | PASS |
| E9 | `unverified` | "Your app trusted a webhook without checking who sent it" | PASS |
| E10 | `zerorows evt_c` | "Your database changed nothing, and showed no error" | PASS |
| E11 | `skipstep evt_d` | "…part of the work was skipped" | PASS |
| E12 | `livemode evt_e` | "Test and live are mixed up" | PASS |
| E13 | `hang evt_f`, wait ~7 min | "…started processing and never finished" | PASS |
| E14 | `missingenv` | "A secret or setting your app needs is missing"; Settings → Secrets: Missing | PASS |
| E15 | `envset` | E14 resolves; shows Set | PASS |
| E16 | Switch to Live | None of the above shown | PASS |

## Screens
| ID | Do | Expect | P/F |
|---|---|---|---|
| S1 | Overview | Counts match events sent; open problems counted; `test` not counted | PASS |
| S2 | Events: each tab, event-type search, source filter, flag filter, reset | Only matching rows | FAIL |
| S3 | Click a failed event | Steps, error, explanation, fix prompt | PASS |
| S4 | Incident → "How to fix" | Plain cause and steps; guesses marked "not confirmed"; codes under Technical details | PASS |
| S5 | Copy fix prompt for each builder | No key, secret or personal data in it | PASS |
| S6 | "I've seen it", then "Mark resolved" | Status changes; moves to Resolved tab | PASS |
| S7 | Settings → Activity | Key create / revoke listed | PASS |
| S8 | Narrow window (phone width) | Menu opens; nothing cut off | PASS |

**S2 issue found:** The "Reports that disagree" filter did not show `evt_e10_zerorows`, even though its event details displayed the `db_zero_rows` flag. The "Test/live mix-up", "Test events", and "Failed security check" filters returned their expected events. The project containing this test event was later deleted, so the issue could not be retested.

## API checks (monitors)
| ID | Do | Expect | P/F |
|---|---|---|---|
| M1 | Add `https://example.com`, expected `200-299` → Run now | Operational; History shows 200 + time | PASS |
| M2 | Add `http://localhost:3001` and `http://192.168.1.1` | Both refused | PASS |
| M3 | Edit M1 expected to `500`, Run now twice (a minute apart) | Down; "Your web address answered with an error" | PASS |
| M4 | Set back to `200-299`, Run now twice | Recovers; incident resolved | PASS |
| M5 | Pause, Resume, Edit (save unchanged), Delete | Each works; unchanged save keeps status | PASS |
| M6 | Field check: `https://api.github.com`, field `current_user_url`, "is there" | Passes; wrong field name fails | PASS |

## Email alerts (optional)

| ID | Do | Expect | P/F |
|---|---|---|---|
| N1 | Add recipients; check confirmation statuses | Confirmed and Waiting for confirmation statuses displayed | PASS |
| N2 | Send a test alert | Test alert email arrives | PASS |
| N3 | Check confirmed vs unconfirmed recipient delivery | Only confirmed recipients receive alerts | PARTIAL — The unconfirmed address contained a typo, so delivery behaviour was not conclusively verified |
| N4 | Resend confirmation to waiting recipient | Confirmation email is received | PARTIAL — The address contained a typo, so successful receipt was not verified |
| N5 | Remove the incorrect/unconfirmed recipient | Recipient is removed | PASS |
| N6 | Refresh Alert emails page | Removed address stays absent; confirmed recipient remains | PASS

## Isolation and deletion
| ID | Do | Expect | P/F |
|---|---|---|---|
| X1 | 2nd account (private window) opens 1st account's `/app/projects/<id>/setup` | Not found | PASS |
| X2 | 2nd account's lists | Nothing from 1st account | PASS |
| X3 | Delete a throwaway project (type its name) | Gone; its key no longer accepted | PASS |
| X4 | Delete the 2nd account (type DELETE) | Signed out; cannot see old data | SKIPPED — avoided deleting a real account |

Delete `signal-manual.mjs` when done.