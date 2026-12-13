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

export const label = value => String(value ?? '').replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());

const OUTCOMES = { processed: 'Processed', failed: 'Failed', skipped_duplicate: 'Duplicate', rejected: 'Invalid' };
export const outcomeLabel = delivery => (delivery.signature === 'invalid' ? 'Invalid' : OUTCOMES[delivery.outcome] ?? 'Pending');

/** A monitor changes state only after several runs agree. Until then a checked one is pending, not unchecked. */
export const monitorLabel = monitor => (!monitor.enabled ? 'Paused' : monitor.state === 'up' ? 'Operational' : monitor.state === 'down' ? 'Degraded' : monitor.lastCheckedAt ? 'Pending' : 'Not checked');

/** One line per incident kind, shown next to its email switch. Keys must match the backend's list (tested). */
export const RULE_TEXT = {
  failed: 'A handler reported a failure.',
  signature_invalid: 'A request failed signature verification.',
  unverified: 'A handler processed an event without verifying its signature.',
  double_processed: 'The same event was processed more than once.',
  incomplete: 'A run started and never reported a finish.',
  slow: 'A handler is close to its time limit.',
  env_mismatch: 'Test events reached a live key, or the other way round.',
  outbound_no_timeout: 'An outbound call has no timeout.',
  outbound_timeout: 'An outbound call timed out.',
  outbound_http_error: 'An outbound call returned an error.',
  outbound_slow: 'An outbound call was slow.',
  monitor_down: 'An API monitor is failing.',
  payment_not_applied: 'A handler finished but did not report a step that your rule requires.',
  email_status_not_applied: 'Resend reported an email event, but your handler did not report the step that records it.',
  env_var_missing: 'Your function reported that a setting (environment variable) it needs has no value.',
};
