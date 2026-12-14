import { AuthClient } from '@supabase/auth-js';
import { config, configError } from './config.js';

// Supabase Auth. The session lives in sessionStorage: it ends with the tab; never localStorage, never a URL we build.
const client = configError ? null : new AuthClient({
  url: `${config.supabaseUrl}/auth/v1`,
  headers: { apikey: config.supabaseKey },
  storage: window.sessionStorage,
  storageKey: 'signal.auth',
  persistSession: true,
  autoRefreshToken: true,
  detectSessionInUrl: true,
  flowType: 'pkce',
});

function ready() {
  if (!client) throw new Error(configError);
  return client;
}

const userOf = session => (session?.user
  ? { id: session.user.id, email: session.user.email || '', name: (session.user.email || 'Account').split('@')[0] }
  : null);

/** Calls back with the current user (null when signed out), now and on every change. Returns the unsubscribe. */
export function watchUser(callback) {
  if (!client) {
    callback(null);
    return () => {};
  }
  const { data } = client.onAuthStateChange((_event, session) => callback(userOf(session)));
  return () => data.subscription.unsubscribe();
}

export async function getToken() {
  if (!client) return null;
  const { data } = await client.getSession();
  return data.session?.access_token ?? null;
}

const TOO_MANY = 'Too many attempts. Wait a minute and try again.';
const UNREACHABLE = 'Could not reach the sign-in service. Try again.';
/** The server refused the request (as opposed to never answering it). */
const refused = error => error.status >= 400 && error.status < 500;

const OAUTH_PROVIDERS = [['google', 'Google'], ['github', 'GitHub']];

/** The providers switched on in Supabase, as [id, name]. None when it cannot be asked: no button that could only fail. */
export async function enabledProviders(fetchImpl = (url, init) => fetch(url, init)) {
  if (!client) return [];
  try {
    const response = await fetchImpl(`${config.supabaseUrl}/auth/v1/settings`, { headers: { apikey: config.supabaseKey }, signal: AbortSignal.timeout(5000) });
    const settings = response.ok ? await response.json() : null;
    return OAUTH_PROVIDERS.filter(([id]) => settings?.external?.[id] === true);
  } catch {
    return []; // unreachable or a broken reply: email sign-in still works
  }
}

/** Leaves the page for the provider. It returns to the sign-in page, where the client swaps the one-time code (PKCE). */
export async function signInWithProvider(provider) {
  const { error } = await ready().signInWithOAuth({ provider, options: { redirectTo: `${window.location.origin}/auth/sign-in` } });
  if (error) throw new Error('Could not start sign-in. Try again.');
}

/** True when the address shows a return from a provider that reported a problem. Its text is never shown. */
export const returnedWithError = (search, hash = '') => [search, hash.replace(/^#/, '')].some(part => new URLSearchParams(part).has('error'));

/** True when the address still carries a one-time code: with nobody signed in, the exchange did not work. */
export const returnedWithCode = search => new URLSearchParams(search).has('code');

/** `needsCode`: the password was right but the address is not confirmed yet (only the right password gets that answer). */
export async function signIn({ email, password }) {
  const { error } = await ready().signInWithPassword({ email, password });
  if (!error) return { needsCode: false };
  if (error.code === 'email_not_confirmed') return { needsCode: true };
  if (error.status === 429) throw new Error(TOO_MANY);
  // One message for every credential problem: nothing reveals whether an address has an account.
  // A server fault or no answer says so instead: it is not the person's password.
  throw new Error(refused(error) ? 'Sign-in failed. Check your email and password.' : UNREACHABLE);
}

/** `signUp` result for an address that already has a confirmed account: no email is sent, so sign-in is the way on. */
export const ACCOUNT_EXISTS = 'account_exists';

/** Returns true when a code was emailed and must be entered before the first sign-in, or ACCOUNT_EXISTS. */
export async function signUp({ email, password }) {
  const { data, error } = await ready().signUp({ email, password });
  if (error) {
    // Said outright only when the project has email confirmation switched off.
    if (error.code === 'user_already_exists' || error.code === 'email_exists') return ACCOUNT_EXISTS;
    if (error.code === 'weak_password') throw new Error('Choose a longer or less common password.');
    if (error.status === 429) throw new Error(TOO_MANY);
    // A 5xx is ours (for example the confirmation email could not be sent): never blame the address for it.
    throw new Error(refused(error) ? 'Could not create the account. Check the address and try again.' : 'Could not create the account right now. Please try again later.');
  }
  // With confirmation on, Supabase answers a taken address with a stand-in user that has no identities.
  if (data.user?.identities?.length === 0) return ACCOUNT_EXISTS;
  return !data.session;
}

/** A request for a code answers alike for a known and an unknown address, throttled (429) or not. */
function emailRequested(error) {
  if (error && error.status !== 429) throw new Error('Could not send the email. Try again later.');
}

export async function resendSignupCode(email) {
  const { error } = await ready().resend({ type: 'signup', email });
  emailRequested(error);
}

export async function sendResetCode(email) {
  const { error } = await ready().resetPasswordForEmail(email);
  emailRequested(error);
}

/** Checks an emailed code. Success signs this tab in. The code is not tied to the tab or device that asked for it. */
async function verifyCode(email, token, type) {
  const { error } = await ready().verifyOtp({ email, token, type });
  if (!error) return;
  if (error.status === 429) throw new Error(TOO_MANY);
  throw new Error(refused(error) ? 'That code is wrong or has expired. Check it or send a new one.' : UNREACHABLE);
}

export const verifySignupCode = ({ email, code }) => verifyCode(email, code, 'email');
export const verifyResetCode = ({ email, code }) => verifyCode(email, code, 'recovery');

/** Only for the session a reset code just opened. */
export async function setNewPassword(password) {
  const { error } = await ready().updateUser({ password });
  if (!error) return;
  if (error.code === 'same_password') throw new Error('Choose a password that differs from your current one.');
  if (error.code === 'weak_password') throw new Error('Choose a longer or less common password.');
  throw new Error(refused(error) ? 'Could not save the password. Send a new code and try again.' : UNREACHABLE);
}

export async function signOut() {
  if (!client) return;
  const { error } = await client.signOut();
  // Server unreachable: still drop the local session.
  if (error) await client.signOut({ scope: 'local' });
}
