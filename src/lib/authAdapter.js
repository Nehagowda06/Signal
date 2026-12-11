import { demoUser } from '../config/demoData';

/*
 * AUTH INTEGRATION SEAM
 * Replace these functions with calls to the generated auth API client.
 * The current adapter is an in-memory UI preview only. It does not establish
 * a trusted server session and must never be used as production authorization.
 */
function assertPreviewAuthEnabled() {
  if (!import.meta.env.DEV) {
    throw new Error('Authentication is not connected yet. Configure the auth API adapter before enabling production sign-in.');
  }
}

export async function signInWithCredentials({ email }) {
  assertPreviewAuthEnabled();
  return { user: { ...demoUser, email, name: email.split('@')[0] || demoUser.name } };
}

export async function signUpWithCredentials({ email }) {
  assertPreviewAuthEnabled();
  return { user: { ...demoUser, email, name: email.split('@')[0] || demoUser.name } };
}

export async function signOutSession() {
  return { ok: true };
}

export async function createDevelopmentSession() {
  if (!import.meta.env.DEV) {
    throw new Error('Development authentication bypass is unavailable outside development.');
  }
  return { user: { ...demoUser } };
}
