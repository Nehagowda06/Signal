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

export async function signIn({ email, password }) {
  const { error } = await ready().signInWithPassword({ email, password });
  // One message for every credential problem: nothing reveals whether an address has an account.
  if (error) throw new Error(error.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'Sign-in failed. Check your email and password.');
}

/** Returns true when the address must be confirmed before the first sign-in. */
export async function signUp({ email, password }) {
  const { data, error } = await ready().signUp({ email, password, options: { emailRedirectTo: `${window.location.origin}/auth/sign-in` } });
  if (error) {
    if (error.code === 'weak_password') throw new Error('Choose a longer or less common password.');
    throw new Error(error.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'Could not create the account. Check the address and try again.');
  }
  return !data.session;
}

export async function signOut() {
  if (!client) return;
  const { error } = await client.signOut();
  // Server unreachable: still drop the local session.
  if (error) await client.signOut({ scope: 'local' });
}
