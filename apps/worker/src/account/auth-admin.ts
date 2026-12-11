// Remove one user's sign-in record at OUR auth provider (Supabase Admin API). The URL comes from OUR config, never
// from a customer, and the user id is our own database value. The service-role key lives only in this process.
import { PermanentError, TransientError } from '@signal/shared';

export interface AuthAdminSettings {
  url: string;
  serviceRoleKey: string;
  timeoutMs: number;
}

export interface AuthAdmin {
  /** Resolves when the record is gone (also when it already was). Throws otherwise. Safe to repeat. */
  deleteUser(userId: string): Promise<void>;
}

export function createAuthAdmin(s: AuthAdminSettings, fetchImpl: typeof fetch = fetch): AuthAdmin {
  return {
    async deleteUser(userId) {
      let status: number;
      try {
        const res = await fetchImpl(`${s.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
          method: 'DELETE',
          redirect: 'error',
          headers: { apikey: s.serviceRoleKey, authorization: `Bearer ${s.serviceRoleKey}` },
          signal: AbortSignal.timeout(s.timeoutMs),
        });
        status = res.status;
        await res.body?.cancel(); // the reply is not used and may echo account data
      } catch (error) {
        throw new TransientError('internal_error', { message: 'auth provider unreachable', cause: error });
      }
      if (status === 200 || status === 204 || status === 404) return;
      const message = `auth provider answered ${status}`;
      if (status === 429 || status >= 500) throw new TransientError('internal_error', { message });
      throw new PermanentError('internal_error', { message }); // wrong key or URL: visible in logs, retried later
    },
  };
}
