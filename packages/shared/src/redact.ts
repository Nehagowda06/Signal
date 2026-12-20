// I3: scrub untrusted text before it is stored/logged/mailed. Web-standard only (SDK reuses this module).
// Server is authoritative: runs again on everything the SDK already scrubbed.
const SECRET_RULES: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]'],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, '[jwt]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]+/g, '[key]'],
  [/\bwhsec_[A-Za-z0-9+/=_-]+/g, '[key]'],
  [/\bsig_(?:test|live)_[A-Za-z0-9_-]+/g, '[key]'],
  [/\bsb_(?:publishable|secret)_[A-Za-z0-9_-]+/g, '[key]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[key]'],
  [/\bre_[A-Za-z0-9_]{20,}/g, '[key]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[key]'],
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?):\/\/\S+/gi, '[connection-string]'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@'"]+@\S+/gi, '[url-with-credentials]'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[number]'],
  [/\b[0-9a-fA-F]{32,}\b/g, '[hex]'],
  [/[A-Za-z0-9+/_-]{40,}={0,2}/g, '[blob]'],
];
// Control + format chars: CR/LF/NUL/ESC…, bidi overrides, zero-width, line/para separators.
const CONTROL_RE = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;
const INPUT_CAP_FACTOR = 8;

/** Control/format/CR/LF → space, secrets → placeholders, then truncate to `max` chars. Never throws. */
export function scrubText(input: string, max: number): string {
  let s = input.slice(0, max * INPUT_CAP_FACTOR).replace(CONTROL_RE, ' ');
  for (const [re, repl] of SECRET_RULES) s = s.replace(re, repl);
  return s.replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Incident subject as people see it. An outside API is keyed `name@host`, which the email rule would hide as an address,
 * so that one separator is reworded before the same scrubbing. Stored keys (and cooldowns) do not change.
 */
export function subjectText(kind: string, subjectKey: string): string {
  return scrubText(kind === 'third_party_unexpected' ? subjectKey.replace(/@(?=[^@]*$)/, ' at ') : subjectKey, 200);
}
