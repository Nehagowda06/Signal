// Build-time settings (Vite). All of them are PUBLIC: they ship inside the bundle. Never put a secret in a VITE_ variable.
const env = import.meta.env ?? {};
const trimmed = value => String(value || '').trim().replace(/\/+$/, '');

export const config = {
  apiBaseUrl: trimmed(env.VITE_API_BASE_URL),
  // Where a customer's deployed app sends reports. Differs from apiBaseUrl when the API is reached through a tunnel.
  ingestUrl: trimmed(env.VITE_INGEST_URL) || trimmed(env.VITE_API_BASE_URL),
  supabaseUrl: trimmed(env.VITE_SUPABASE_URL),
  supabaseKey: String(env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim(),
};

/** An address on this computer: a deployed app cannot send to it. */
export const isLocalAddress = value => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(value);

/** A secret key in a browser bundle would hand every visitor the whole project: refuse to use it. */
const secretKey = config.supabaseKey.startsWith('sb_secret_');
/** The project's API address is an origin. A dashboard page address is an easy thing to copy instead. */
function isProjectAddress(value) {
  try {
    const url = new URL(value);
    return url.pathname === '/' && url.hostname !== 'supabase.com';
  } catch { return false; }
}

// Sign-in needs only the two Supabase values. Without VITE_API_BASE_URL project data says it is unavailable.
function signInProblem() {
  if (secretKey) return 'VITE_SUPABASE_PUBLISHABLE_KEY holds a secret key. Use the publishable key and rotate the secret one.';
  if (!config.supabaseUrl || !config.supabaseKey) return 'Set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY, then rebuild.';
  if (!isProjectAddress(config.supabaseUrl)) return 'VITE_SUPABASE_URL must be the project API address (https://<project-ref>.supabase.co), not a dashboard page.';
  return '';
}
const problem = signInProblem();

// Visitors get a plain line; whoever runs the site finds the setting names in the browser console.
if (problem && typeof document !== 'undefined') console.warn(problem);
export const configError = problem ? 'Sign-in is not available right now. Please try again later.' : '';

// Mirrors the Supabase Auth dashboard (docs/auth-email-codes.md). The server enforces them; change both together.
export const authRules = Object.freeze({ passwordMin: 8, codeLength: 6, codeMinutes: 15 });
