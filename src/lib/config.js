// Build-time settings (Vite). All of them are PUBLIC: they ship inside the bundle. Never put a secret in a VITE_ variable.
const env = import.meta.env ?? {};
const trimmed = value => String(value || '').trim().replace(/\/+$/, '');

export const config = {
  apiBaseUrl: trimmed(env.VITE_API_BASE_URL),
  supabaseUrl: trimmed(env.VITE_SUPABASE_URL),
  supabaseKey: String(env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim(),
};

/** A secret key in a browser bundle would hand every visitor the whole project: refuse to use it. */
const secretKey = config.supabaseKey.startsWith('sb_secret_');
export const configError = secretKey
  ? 'VITE_SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key and rotate the secret one.'
  : config.apiBaseUrl && config.supabaseUrl && config.supabaseKey
    ? ''
    : 'Set VITE_API_BASE_URL, VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY, then restart.';

// Mirrors the Supabase Auth dashboard (docs/auth-email-codes.md). The server enforces them; change both together.
export const authRules = Object.freeze({ passwordMin: 8, codeLength: 6, codeMinutes: 15 });
