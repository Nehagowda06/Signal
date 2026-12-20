// Sign-in redirect settings form (Settings). The server decides what is valid; this only shapes the body.
export const EMPTY_OAUTH = { appOrigin: '', redirectUris: '', callbackPath: '' };

export const OAUTH_ISSUE_LABEL = {
  local_host: 'points at the machine itself (localhost)',
  tunnel_host: 'points at a temporary tunnel',
  preview_host: 'points at a preview or development address',
  plain_http: 'uses http, not https',
  other_host: 'is on a different host than your app',
  trailing_slash: 'differs from your callback path only by a slash at the end',
  other_path: 'has a different path than your callback path',
};

export const oauthFormOf = config => ({ appOrigin: config.appOrigin, redirectUris: config.redirectUris.join('\n'), callbackPath: config.callbackPath ?? '' });

export function oauthBodyOf(form) {
  const appOrigin = form.appOrigin.trim().replace(/\/+$/, '');
  const redirectUris = [...new Set(form.redirectUris.split(/\s+/).filter(Boolean))];
  const callbackPath = form.callbackPath.trim();
  if (redirectUris.length === 0) throw new Error('Add at least one redirect address.');
  if (redirectUris.length > 10) throw new Error('At most 10 redirect addresses.');
  if (callbackPath && !callbackPath.startsWith('/')) throw new Error('The callback path starts with /.');
  return { appOrigin, redirectUris, ...(callbackPath ? { callbackPath } : {}) };
}
