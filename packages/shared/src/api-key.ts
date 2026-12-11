import { ENV_KINDS, PRODUCT, type EnvKind } from './product';

// Web-standard APIs only (crypto.subtle / getRandomValues / btoa): this module may be reused by the SDK.
// Format: <keyPrefix>_<test|live>_<32 random bytes base64url> (43 chars).
const KEY_RE = new RegExp(`^${PRODUCT.keyPrefix}_(${ENV_KINDS.join('|')})_[A-Za-z0-9_-]{43}$`);
const PREFIX_LEN = PRODUCT.keyPrefix.length + 1 + 4 + 1 + 4; // "sig_test_AbCd"

function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** New key. `raw` is shown to the user once, never stored; `prefix` is the non-secret display part. */
export function generateApiKey(env: EnvKind): { raw: string; prefix: string } {
  const raw = `${PRODUCT.keyPrefix}_${env}_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
  return { raw, prefix: raw.slice(0, PREFIX_LEN) };
}

/** Shape check only (no secrets learned). null → not one of our keys. */
export function parseApiKey(raw: string): { env: EnvKind } | null {
  const m = KEY_RE.exec(raw);
  const env = m?.[1];
  return env === 'test' || env === 'live' ? { env } : null;
}

/** SHA-256 of the raw key: the only form ever stored or looked up. */
export async function hashApiKey(raw: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw)));
}
