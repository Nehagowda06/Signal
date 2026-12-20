// P3.4: which reported addresses and setting names look wrong. Pure. Everything here is a HYPOTHESIS from a host name or a
// variable name (I11): Signal never sees a value, a path or the address registered at the provider.

export const DEPLOY_ENVS = ['production', 'preview', 'development', 'unknown'] as const;
export type DeployEnv = (typeof DEPLOY_ENVS)[number];
export const URL_SCHEMES = ['http', 'https', 'other'] as const;
export type UrlScheme = (typeof URL_SCHEMES)[number];

/** Host shapes, each from the provider's own docs. A shape no doc states is left out (never guess). */
export const URL_HOST_RULES = {
  local: { hosts: ['localhost', '127.0.0.1', '0.0.0.0', '::1'], suffixes: ['.localhost', '.local'] },
  tunnel: {
    // ngrok: https://ngrok.com/docs/universal-gateway/domains/ · Cloudflare Quick Tunnels docs. Read 2026-12-20.
    suffixes: ['.ngrok-free.app', '.ngrok-free.dev', '.ngrok.app', '.ngrok.dev', '.ngrok.io', '.ngrok.pizza', '.trycloudflare.com'],
  },
  preview: {
    // Replit development URL `*.replit.dev`: docs.replit.com development-urls. Vercel branch URL `<project>-git-<branch>-<scope>.vercel.app`:
    // vercel.com/docs/deployments/generated-urls. Read 2026-12-20.
    suffixes: ['.replit.dev'],
    vercelBranch: /-git-[a-z0-9-]+\.vercel\.app$/,
  },
} as const;

export type UrlReason = 'local_host' | 'tunnel_host' | 'preview_host' | 'plain_http';

const endsWithAny = (host: string, suffixes: readonly string[]): boolean => suffixes.some((s) => host.endsWith(s));

/**
 * Why an address looks wrong where it runs, or null. A development deployment is never judged. With no deployment kind the
 * Signal environment decides: a live key means production, a test key may be a developer's own machine.
 */
export function urlSuspicion(u: { host: string; scheme: UrlScheme; deployEnv: DeployEnv; env: 'test' | 'live' }): UrlReason | null {
  if (u.deployEnv === 'development') return null;
  const production = u.deployEnv === 'production' || (u.deployEnv === 'unknown' && u.env === 'live');
  const deployed = production || u.deployEnv === 'preview';
  const { local, tunnel, preview } = URL_HOST_RULES;
  if (deployed && ((local.hosts as readonly string[]).includes(u.host) || endsWithAny(u.host, local.suffixes))) return 'local_host';
  if (deployed && endsWithAny(u.host, tunnel.suffixes)) return 'tunnel_host';
  if (production && (endsWithAny(u.host, preview.suffixes) || preview.vercelBranch.test(u.host))) return 'preview_host';
  if (production && u.scheme === 'http') return 'plain_http';
  return null;
}

// Frameworks put variables with these prefixes into the JavaScript every visitor downloads.
const PUBLIC_PREFIX = /^(?:NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_)/;
// Only words that never belong in a browser. Plain KEY and TOKEN are left out: publishable and map keys are public by design.
const SECRET_WORD = /(?:SECRET|SERVICE_ROLE|PRIVATE|PASSWORD|DATABASE_URL)/i;

export const looksPublicSecret = (name: string): boolean => PUBLIC_PREFIX.test(name) && SECRET_WORD.test(name);
