# Stripe event fixtures

**Two are real:** `invoice.paid` and `payment_intent.succeeded` have the object of a real test-mode event (read 2026-12-27,
API version 2026-12-16.endive). Ids, dates and amounts are replaced, personal values are planted ones; the envelope around the object is written by hand.
**Six are not:** written 2026-12-11 from the shape in Stripe's API reference (docs.stripe.com/api/events/object);
`api_version` and ids are made up. P2.2 asks for real ones: the test account has no such events yet.
Every file carries planted customer data (`canary…`, `987654321`) that must never reach Signal.
Planted values stay low-entropy: a secret-looking one (even a fake) makes the gitleaks scan in CI fail.
