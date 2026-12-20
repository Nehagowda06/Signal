// Display helpers. Timestamps come from the server in UTC and are shown in the viewer's local time.
export function formatTime(value) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.valueOf()) ? date.toLocaleString() : '—';
}

export function ago(value, now = Date.now()) {
  const date = value ? new Date(value).valueOf() : Number.NaN;
  if (Number.isNaN(date)) return '—';
  const seconds = Math.max(0, Math.round((now - date) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

/** Share of finished runs that succeeded (a handled duplicate counts as success). `—` when nothing finished. */
export function successRate(counts) {
  const good = (counts?.processed ?? 0) + (counts?.duplicate ?? 0);
  const finished = good + (counts?.failed ?? 0);
  return finished === 0 ? '—' : `${Math.round((good / finished) * 1000) / 10}%`;
}

export const label = value => String(value ?? '').replaceAll('_', ' ').replace(/^./, first => first.toUpperCase()).replace(/^Api\b/, 'API');

const OUTCOMES = { processed: 'Processed', failed: 'Failed', skipped_duplicate: 'Duplicate', rejected: 'Invalid' };
export const outcomeLabel = delivery => (delivery.signature === 'invalid' ? 'Invalid' : OUTCOMES[delivery.outcome] ?? 'Pending');

/** How sure Signal is: `evidence` was observed, a `hypothesis` is its best explanation (I11). */
export const basisLabel = basis => (basis === 'evidence' ? 'Confirmed' : 'Likely cause');

/** A monitor changes state only after several runs agree. Until then a checked one is pending, not unchecked. */
export const monitorLabel = monitor => (!monitor.enabled ? 'Paused' : monitor.state === 'up' ? 'Operational' : monitor.state === 'down' ? 'Degraded' : monitor.lastCheckedAt ? 'Pending' : 'Not checked');

/** One line per incident kind, shown next to its email switch. Keys must match the backend's list (tested). */
export const RULE_TEXT = {
  failed: 'Your code hit an error while handling a webhook.',
  signature_invalid: 'A webhook failed its security check.',
  unverified: 'Your app trusted a webhook without checking who sent it.',
  double_processed: 'The same event was handled twice.',
  incomplete: 'A webhook started and never finished.',
  slow: 'Handling a webhook takes almost too long.',
  env_mismatch: 'Test and live are mixed up.',
  outbound_no_timeout: 'A call to another service has no time limit.',
  outbound_timeout: 'A call to another service took too long.',
  outbound_http_error: 'Another service answered with an error.',
  outbound_slow: 'Another service is answering slowly.',
  monitor_down: 'A web address you watch is not working.',
  payment_not_applied: 'A payment or plan change was not saved.',
  email_status_not_applied: 'Your app did not record what happened to an email.',
  env_var_missing: 'A secret or setting your app needs is missing.',
  env_public_secret: 'A secret may be visible to visitors of your site.',
  config_url_suspect: 'A web address in your settings looks wrong.',
  cors_misconfig: 'Your API would refuse calls from your website (CORS).',
  oauth_config_inconsistent: 'Your sign-in redirect settings do not match each other.',
  route_errors: 'One of your API routes keeps failing.',
  route_slow: 'An API route is close to its time limit.',
  route_incomplete: 'An API request started and never finished.',
  auth_failure_spike: 'Far more requests than usual are refused at sign-in.',
  response_inconsistent: 'An API route answers in different shapes.',
  third_party_unexpected: 'An outside API your app calls answers unexpectedly.',
};
