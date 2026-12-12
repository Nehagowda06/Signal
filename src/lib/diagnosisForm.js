import { formatTime } from './format';

// Webhook diagnosis card (P2.6 UI). Wording of the answer comes from the server (fixed templates); this file only holds
// the words for enums, the URL pre-check and the time formatting. The server validates the URL again (deny list included).

export const PROBE_URL_MAX = 2048;

/** Quick check before sending. Returns a plain message, or null when the text may be sent. */
export function probeUrlError(text) {
  const value = String(text).trim();
  if (!value) return 'Enter the webhook URL.';
  if (value.length > PROBE_URL_MAX) return `The URL is longer than ${PROBE_URL_MAX} characters.`;
  if (!/^https?:\/\/\S+$/i.test(value)) return 'Use a full address that starts with https:// (no spaces).';
  return null;
}

/** Hypotheses are guesses: the word says how well the evidence fits, never that it is certain. */
export const CONFIDENCE_WORD = { high: 'Best fit', medium: 'Possible', low: 'Less likely' };

/** One short phrase per endpoint check class. */
export const PROBE_WORD = {
  no_probe: 'not set up',
  pending: 'waiting for the first run',
  not_judged: 'could not be checked',
  reachable: 'the URL answered',
  gateway_auth: 'answered 401 or 403',
  not_found: 'answered 404 (not found)',
  crashing: 'answered with a server error',
  unreachable: 'no answer',
  other: 'answered with an unusual status',
};

export const probeLine = (probe) => {
  const parts = [PROBE_WORD[probe.class] ?? probe.class];
  if (probe.status !== null) parts.push(`status ${probe.status}`);
  if (probe.checkedAt) parts.push(`checked ${formatTime(probe.checkedAt)}`);
  return parts.join(' · ');
};

/** Server times arrive as ISO strings inside plain text values; show them in local time. */
export const observedValue = (value) => (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? formatTime(value) : value);
