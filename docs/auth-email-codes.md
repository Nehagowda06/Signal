# Sign-in with emailed codes

Supabase Auth does the work; the dashboard only calls it. No emailed links.

| Screen | Path | Supabase call |
|---|---|---|
| Sign up → enter code | `/auth/sign-up` → `/auth/confirm` | `signUp`, `verifyOtp` type `email` |
| New confirmation code | `/auth/confirm` | `resend` type `signup` |
| Forgot password | `/auth/forgot-password` | `resetPasswordForEmail` |
| Code → new password | `/auth/reset-password` | `verifyOtp` type `recovery`, `updateUser` |

A code works on any tab or device. A password change ends the account's other sessions (seen on a local Auth server, v2.199.0).

## Supabase dashboard settings (required, done by hand)

1. **Authentication → Emails → SMTP settings:** custom SMTP. Gmail: host `smtp.gmail.com`, port `587`, user and sender = the Gmail address, password = a Google App Password (needs 2-Step Verification). Without custom SMTP, Supabase only emails members of your own team.
2. **Authentication → Emails → Templates:** replace both bodies. They must contain `{{ .Token }}` and no `{{ .ConfirmationURL }}`.

Confirm sign up (subject: `Your Signal confirmation code`):

```html
<h2>Confirm your email</h2>
<p>Your Signal code is:</p>
<p><strong>{{ .Token }}</strong></p>
<p>Enter it on the Signal confirm screen. If you did not sign up, ignore this email.</p>
```

Reset password (subject: `Your Signal password reset code`):

```html
<h2>Reset your password</h2>
<p>Your Signal code is:</p>
<p><strong>{{ .Token }}</strong></p>
<p>Enter it on the Signal reset screen. If you did not ask for this, ignore this email.</p>
```

3. **Authentication → Sign In / Providers → Email:** "Confirm email" on · Email OTP length `6` · Email OTP expiry `900` seconds · minimum password length `8`.

The dashboard shows the same three values from `authRules` in `src/lib/config.js`: change both together.
