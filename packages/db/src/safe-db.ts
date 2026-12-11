import { PermanentError, type AppEnv } from '@signal/shared';

/** Refuse dev/test/migrate boot against production or non-allowlisted host. Message never includes credentials. */
export function assertSafeDb(url: string, opts: { appEnv: AppEnv; allowedHosts: readonly string[] }): void {
  if (opts.appEnv === 'production') {
    throw new PermanentError('unsafe_database', { message: 'Refusing: APP_ENV=production' });
  }
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch (cause) {
    throw new PermanentError('unsafe_database', { message: 'Refusing: unparsable database url', cause });
  }
  if (host === '' || !opts.allowedHosts.includes(host)) {
    throw new PermanentError('unsafe_database', { message: `Refusing: host not allowlisted (${host || 'none'})` });
  }
}
