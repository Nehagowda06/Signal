import { describe, expect, it } from 'vitest';
import { alertErrorText, hasConfirmedRecipient, NO_CONFIRMED } from '../src/lib/alertMessages';

describe('alert messages', () => {
  it('explains a rate limit instead of printing "Too many requests"', () => {
    expect(alertErrorText({ status: 429, code: 'rate_limited', message: 'Too many requests' })).toMatch(/wait a minute/i);
    expect(alertErrorText({ status: 429, retryAfterSeconds: 12.2 })).toMatch(/13 seconds/);
  });
  it('passes other messages through and never returns empty text', () => {
    expect(alertErrorText({ message: 'Recipient limit reached' })).toBe('Recipient limit reached');
    expect(alertErrorText(undefined)).toMatch(/try again/i);
  });
  it('a test alert needs one confirmed, unblocked address', () => {
    expect(hasConfirmedRecipient([])).toBe(false);
    expect(hasConfirmedRecipient([{ status: 'pending' }, { status: 'muted' }])).toBe(false);
    expect(hasConfirmedRecipient([{ status: 'verified', suppressed: true }])).toBe(false);
    expect(hasConfirmedRecipient([{ status: 'pending' }, { status: 'verified', suppressed: false }])).toBe(true);
    expect(NO_CONFIRMED).toMatch(/confirm/i);
  });
});
