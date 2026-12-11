# Stripe event fixtures

**Not real events.** Written 2026-12-11 from the shape in Stripe's API reference (docs.stripe.com/api/events/object);
`api_version` and ids are made up. P2.2 asks for sanitized real test-mode events: replace these when they exist.
Every file carries planted customer data (`canary…`, `987654321`) that must never reach Signal.
Planted values stay low-entropy: a secret-looking one (even a fake) makes the gitleaks scan in CI fail.
