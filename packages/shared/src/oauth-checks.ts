import { z } from 'zod';
import { urlSuspicion, type UrlReason } from './config-checks';
import { isOrigin } from './cors';

// P3.7: do the sign-in redirect settings the user DECLARED agree with each other? Pure and deterministic. This is a consistency
// check of what was typed into Signal, NOT a check of the provider's console: Signal never reads it (I11). Every text that shows
// a result must say so.

export const OAUTH_LIMITS = { redirectUris: 10, uriMax: 500, pathMax: 300 } as const;

/** A registered redirect address: absolute http(s), no credentials, query or fragment (nothing secret belongs in it). */
export function isRedirectUri(value: string): boolean {
  if (value.length > OAUTH_LIMITS.uriMax || /[\s\p{Cc}]/u.test(value)) return false;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return false;
  }
  return (u.protocol === 'https:' || u.protocol === 'http:') && u.username === '' && u.password === '' && u.search === '' && u.hash === '' && !value.includes('?') && !value.includes('#');
}

export const oauthSpecSchema = z.object({
  appOrigin: z.string().max(300).refine(isOrigin, 'scheme://host[:port], nothing after it'),
  redirectUris: z.array(z.string().refine(isRedirectUri, 'a full http(s) address without ? or #')).min(1).max(OAUTH_LIMITS.redirectUris),
  callbackPath: z.string().max(OAUTH_LIMITS.pathMax).regex(/^\/[A-Za-z0-9._~\-/%]*$/).optional(),
}).strict();
export type OauthSpec = z.infer<typeof oauthSpecSchema>;

export const OAUTH_ISSUES = ['local_host', 'tunnel_host', 'preview_host', 'plain_http', 'other_host', 'trailing_slash', 'other_path'] as const;
export type OauthIssue = (typeof OAUTH_ISSUES)[number];

export interface OauthUriResult {
  uri: string;
  /** Empty = this registered address matches the app. */
  issues: OauthIssue[];
}

export interface OauthResult {
  /** At least one registered address matches the declared app (and the app address itself is sound). */
  consistent: boolean;
  /** Why the app address itself looks wrong for where it runs, or null. */
  originIssue: UrlReason | null;
  uris: OauthUriResult[];
}

const suspicion = (url: URL, env: 'test' | 'live'): UrlReason | null =>
  urlSuspicion({ host: url.hostname.replace(/^\[|\]$/g, ''), scheme: url.protocol === 'https:' ? 'https' : 'http', deployEnv: 'unknown', env });

/**
 * The check fails only when NO registered address can serve the app: a second, local address beside a correct one is normal
 * and is listed, not alarmed on. In the test environment a local app address is a developer's own machine and is accepted.
 */
export function evaluateOauth(spec: OauthSpec, env: 'test' | 'live'): OauthResult {
  const app = new URL(spec.appOrigin);
  const originIssue = suspicion(app, env);
  const uris = spec.redirectUris.map((raw): OauthUriResult => {
    const u = new URL(raw);
    const issues = new Set<OauthIssue>();
    const s = suspicion(u, env);
    if (s !== null) issues.add(s);
    if (u.host !== app.host) issues.add('other_host');
    else if (u.protocol !== app.protocol) issues.add(u.protocol === 'http:' ? 'plain_http' : 'other_host');
    const want = spec.callbackPath;
    if (want !== undefined && u.pathname !== want) issues.add(u.pathname.replace(/\/+$/, '') === want.replace(/\/+$/, '') ? 'trailing_slash' : 'other_path');
    // The app's own address being local (test keys) is not a fault of a redirect address that matches it.
    if (u.host === app.host && originIssue === null) issues.delete('local_host');
    return { uri: raw, issues: [...issues] };
  });
  return { consistent: originIssue === null && uris.some((u) => u.issues.length === 0), originIssue, uris };
}

export const OAUTH_ISSUE_TEXT: Readonly<Record<OauthIssue, string>> = {
  local_host: 'points at the machine itself (localhost)',
  tunnel_host: 'points at a temporary tunnel',
  preview_host: 'points at a preview or development address',
  plain_http: 'uses http instead of https',
  other_host: 'is on a different host than your app',
  trailing_slash: 'differs from your callback path only by a slash at the end',
  other_path: 'has a different path than your callback path',
};

/** The one line an incident shows: the first thing wrong, in plain words. */
export function oauthReason(r: OauthResult): string {
  if (r.originIssue !== null) return `your app address ${OAUTH_ISSUE_TEXT[r.originIssue]}`;
  const best = [...r.uris].sort((a, b) => a.issues.length - b.issues.length)[0];
  const issue = best?.issues[0];
  return issue === undefined ? 'no registered address matches your app' : `the closest registered address ${OAUTH_ISSUE_TEXT[issue]}`;
}
