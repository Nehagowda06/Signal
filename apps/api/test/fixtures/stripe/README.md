# Stripe event fixtures

The objects come from real test-mode events, read 2026-12-27 (API version 2026-12-16.endive; six made with `stripe trigger`).
Ids, dates and amounts are replaced, personal values and metadata are planted ones; the envelope around the object is written by hand.
Every file carries planted customer data (`canary…`, `987654321`) that must never reach Signal.
Planted values stay low-entropy: a secret-looking one (even a fake) makes the gitleaks scan in CI fail.
