# Webhook not triggering: diagnosis (P2.6)

Answers "why do no webhooks arrive?" from Signal's own data plus one optional GET at the webhook URL. API only so far (no dashboard view yet).

## API (session auth, owner only; other users get 404)
- `GET /v1/projects/{id}/environments/{env}/diagnosis`: computed on every call, nothing stored.
- `PUT .../diagnosis/probe {url}`: set the URL for the endpoint check (one per environment). Same URL rules as a monitor (https/http, no credentials, allowed ports, no private or metadata addresses). Changing the URL resets the result and runs it now.
- `POST .../diagnosis/probe/run`: make it due now (202). Refused (429) when the last result is younger than the minimum monitor gap.
- `DELETE .../diagnosis/probe`.

## Evidence vs Hypothesis
- `observed` = Evidence: counts and times from our tables (webhooks received per mode, last one, SDK last reported, signatures, mode mismatches, runs processed/failed, endpoint check class). Synthetic (test button) events never count.
- `hypotheses` = Hypothesis: ranked best first, each with `confidence` (high/medium/low, a ranking aid, not a probability), the evidence that supports it and ONE next action. `basis` is always `hypothesis`. `cannotKnow` lists what Signal cannot see (whether the provider tried to send; what a POST does).
- All sentences are fixed templates: no customer text reaches the answer. Only facts (numbers, enums, our timestamps) are interpolated.

## Scenarios (first match wins)
| scenario | when | top hypotheses (by facts) |
|---|---|---|
| `only_other_mode` | none in this mode ever, some in the other | endpoint missing in this mode; other mode's key used; (probe findings) |
| `never_any_event` | none in either mode | probe 404 / 401-403 / 5xx / no answer; else SDK not reporting (no ping) or provider not sending |
| `events_stopped` | last event older than 24 h | probe findings; provider endpoint disabled; quiet traffic (last) |
| `all_signatures_invalid` | window: invalid > 0, valid = 0 | mode mixed (if mismatches); wrong signing secret; body changed before verify; clock |
| `all_failed` | window: failed > 0, processed = 0 | missing setting (if reported); handler throws; dependency; recent change |
| `no_problem_seen` | otherwise | none: nothing is invented |

Window = 7 days. "Ever received" counts at most 1000 rows and only what retention (30 days) still holds, so an app silent for over 30 days reads as `never_any_event`.

## Endpoint check (monitor kind `endpoint_probe`)
- Fetched by the monitor process through `safeFetch` (never in the API), GET only, no body read.
- Judges nothing: any HTTP answer is a pass (expected status 100-599), so only "no answer" is a fail; threshold 1; interval at least 1 h. Never opens a `monitor_down` incident, never alerts (the `monitor` job finds no incident to open). It is not in the API monitors list, not counted in the monitor quota or the overview.
- Class (heuristic, Hypothesis): 2xx / 400 / 405 = reachable (handler or gateway answered) · 401 / 403 = gateway-style (JWT verification likely on; Supabase checks a login token by default, webhooks need it off) · 404 = wrong name or not deployed · 5xx = crashing · DNS / connect / TLS / timeout = unreachable · other statuses = other. A target we may not fetch (private/denied) or our own failure = `not_judged`: said so, never blamed on the app (I11).
- A GET says little about a POST-only handler; the check is one more input, not a verdict.

## Limits
- One probe per environment. No headers, no body, no secrets.
- Probe result rows stay in `monitor_checks` (retention applies as for monitors).
## UI
Setup page, step 3 (Verify), below "Nothing arrived?": card "Webhooks not arriving?" with a "Find out why" button (nothing is requested until it is pressed). Shows the summary, what Signal saw (Evidence), ranked explanations each marked Hypothesis with its next action, the endpoint check (add, change, check again, remove, refresh) and what Signal cannot tell. The probe URL is shown as text. Pre-check of the URL in the browser (`src/lib/diagnosisForm.js`); the server validates again. Not clicked in a running app (no local sign-in stack).
