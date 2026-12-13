# ADR 005 — Sign in with Google and GitHub (2026-12-13) — Status: ACCEPTED (user request 2026-12-13)
Extends ADR 001 (Supabase Auth email+password). Adds two OAuth providers in Supabase Auth, PKCE, returning to `/auth/sign-in`.
Backend unchanged: same Supabase access token, same `sub` → user. Accounts with the same verified email are one user (Supabase automatic linking).
Buttons shown only for providers Supabase reports as on. Provider error text is never displayed. No new dependency; no secret in the frontend.
Risk: whoever controls a user's Google or GitHub account with that email can sign in to their Signal account.
