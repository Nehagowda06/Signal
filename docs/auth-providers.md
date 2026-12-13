# Sign in with Google and GitHub

The buttons show only when Supabase says the provider is on (`GET /auth/v1/settings`), so nothing appears until you set it up.
Code: `src/lib/auth.js`, `src/pages/AuthPage.jsx`. No server change: the API verifies the same Supabase token.

Callback address for both providers: `https://<project-ref>.supabase.co/auth/v1/callback` (Supabase shows it on each provider's card).

## Once, in Supabase
Authentication → URL Configuration:
- Site URL: your live address.
- Redirect URLs: add `https://<your-site>/auth/sign-in` (and `http://localhost:5173/auth/sign-in` for local work). Any address not
  listed is replaced by the Site URL.

## GitHub
1. https://github.com/settings/developers → New OAuth App. Homepage URL = your site. Authorization callback URL = the callback above.
2. Copy the Client ID, generate a Client secret.
3. Supabase → Authentication → Sign In / Providers → GitHub: turn on, paste both, Save.

## Google
1. https://console.cloud.google.com → pick or create a project → APIs & Services → OAuth consent screen (External).
2. Credentials → Create credentials → OAuth client ID → Web application. Authorized redirect URI = the callback above.
3. Supabase → Authentication → Sign In / Providers → Google: turn on, paste Client ID and secret, Save.

The client secrets live in Supabase only. Never put them in this repository, in Vercel `VITE_` values or in a chat.

## Accounts with the same email
Supabase joins a Google or GitHub sign-in to the existing account with the same verified email address
(https://supabase.com/docs/guides/auth/auth-identity-linking). Unconfirmed identities of that address are removed first.
