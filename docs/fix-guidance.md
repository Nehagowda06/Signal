# Fix guidance (P1.8 as built)

Code: catalog `packages/shared/src/fix-catalog.ts`, classifier `fix-classify.ts`, guide + copy-fix-prompt `fix-guide.ts`; email wiring `apps/worker/src/alerts/template.ts`. No migration, no new dependency, no LLM: pure functions over data already stored (incident kind + scrubbed evidence).

## Flow
incident (kind, evidence) → `classifyIncident` → ONE code → `fixGuide` (static hint + allowlisted evidence) → email body now; dashboard + `buildFixPrompt` (copy button) in P1.9.

## Codes (`FIX_CODES`)
SIG_INVALID · SIG_MISSING_HEADER · SIG_BODY_NOT_RAW · SIG_TIMESTAMP_TOLERANCE · SIG_UNVERIFIED · PROC_UNHANDLED (generic) · PROC_STEP_FAILED (generic, names the step) · PROC_DB_ERROR · PROC_DB_ZERO_ROWS (P2.3: from the `ctx.db` step code `db_error[:<pg code>]` / `db_zero_rows`, for a `failed` delivery, or as the more specific guidance of a `payment_not_applied` incident (P2.4) when the handler swallowed the error and answered 2xx) · PROC_STEP_MISSING (P2.4, kind `payment_not_applied`, docs/expected-steps.md) · ENV_VAR_MISSING (P2.5, kind `env_var_missing`, docs/edge-and-env.md) · PROC_INCOMPLETE · PROC_SLOW · DUP_DOUBLE_PROCESSED · ENV_MODE_MISMATCH · NET_NO_TIMEOUT · NET_TIMEOUT · NET_HTTP_ERROR · NET_SLOW · MON_DOWN_STATUS · MON_SLOW · MON_ASSERT_FAIL · MON_DNS · MON_TLS · MON_UNREACHABLE · MON_RESPONSE · MON_BLOCKED (neutral) · MON_INTERNAL (our side) · MON_FAILED (generic) · CFG_NOT_RECEIVING · CFG_SIGNATURE_UNVERIFIED · CFG_MODE_MIXED · CFG_NO_TIMEOUT · CFG_OUTCOME_MISSING · CFG_INCOMPLETE (readiness checks). `email_status_not_applied` (P2.7) uses the same two (missing step / database).
Every code is reachable (test) and every incident kind / monitor error code maps to one (exhaustive tests).
**Dropped from the spec (2026-12-13):** SIG_MODE_MISMATCH. A test-vs-live secret produces the same "signature did not match" error as any wrong secret, and the body of a rejected request is never read, so nothing can tell them apart. It shows as SIG_INVALID with that cause listed. Decision: docs/adr/003 D2. CFG_* codes are produced by the readiness checks (P1.11), not the classifier.

**Signature rejects:** a rejected `ctx.verify` sends no error text. The SDK maps the verifier error to a reason code on the host (`rejectReasonFor`: `sig_missing_header` | `sig_body_not_raw` | `sig_timestamp_tolerance`), stored as `reject_reason`, carried in evidence. Older SDK copies send the error class and show SIG_INVALID.

## Classifier (rules)
- Only kind `failed` uses message patterns (`FAILED_PATTERNS`, each with its public source, order = specific before generic). Everything else maps by kind (the detector already proved it) or, for `monitor_down`, by the monitor's last result/error code.
- Verified 2026-12-10: Stripe docs ("Webhook signature verification failed. Err: No signatures found matching the expected signature for payload."; wrong endpoint secret, body modified by framework, test vs live/CLI secrets), stripe-node raw-body error ("Webhook payload must be provided as a string or a Buffer instance representing the _raw_ request body. Payload was provided as a parsed JavaScript object instead."), stripe-node failure reason `timestamp_outside_tolerance` (default tolerance 300 s), Svix timestamp errors read from the Svix Ruby verifier ("Message timestamp too old/new", 5 min; the Svix JS SDK delegates to the `standardwebhooks` package, whose source was not read: same wording assumed, pattern is lenient), error class names `SignatureVerificationError` / `WebhookVerificationError`.
- **Not verifiable from a primary source here, so NOT matched:** Svix "Missing required headers" / "No matching signature found" text, octokit webhook messages. A `WebhookVerificationError` class with an unknown message → generic SIG_INVALID. Unknown message → PROC_UNHANDLED with a generic hint. Never guessed.
- Linear-time patterns, input re-scrubbed + bounded (80/80/200 chars). Re-verify the patterns when a provider library changes its messages.

## Guide (what the user sees)
`title`, `observed` (EVIDENCE: what the data show), `causes` (HYPOTHESIS, labeled; may be empty), `steps`, `evidence` (only the code's allowlisted fields, scrubbed ≤200 chars, UNTRUSTED: render as text), per-builder `notes`. Catalog text is static and versioned (`FIX_CATALOG_VERSION`); lint tests: bounded, plain text, no secret-shaped strings, no markup/links, evidence text carries no hedging words.
Email subject and heading stay fixed per KIND (never per classified code: that would let evidence steer the subject).

## Copy-fix-prompt (I12)
`buildFixPrompt({builder, env, kind, guide})`, builders: lovable, bolt, v0, cursor, claude_code, replit (product vocabulary from the spec). Template = static instructions + ONE data block `<<<UNTRUSTED-DATA-<24 hex>` … `UNTRUSTED-DATA-<24 hex>>>>` (Web Crypto random per prompt, redrawn if it occurs in the data, offending line dropped after 3 tries).
- Untrusted text only via allowlisted fields; scrub (secrets, control, bidi, CR/LF), backticks/tildes/angle brackets removed, per value ≤200, block ≤1200, prompt ≤4000.
- Test property: everything OUTSIDE the data block is byte-identical for hostile and benign evidence (injection corpus: instructions, fake system lines, code fences, our own markers, bidi, CRLF, HTML, 100k chars, other tools' delimiters).
- Ask: root cause, smallest change, keep signature verification + idempotency, no secrets in code, explain + test steps.

## Open / limits
Prompt text is not model-tested against any builder. Dashboard display + copy button = P1.9. Builder notes make only public-doc claims (raw body reading, `constructEventAsync` on Deno edge, `express.raw` before `express.json`, `waitUntil`); re-check when those tools change.
