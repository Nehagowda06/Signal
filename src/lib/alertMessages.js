// Plain words for what happens after the recipient buttons. "Queued" is honest: the worker sends the mail on its next run.
export const ADDED = 'Added. A confirmation email is queued and should arrive within about two minutes. Check your spam folder too.';
export const RESENT = 'Confirmation email queued. It should arrive within about two minutes. Check your spam folder too.';
export const TEST_QUEUED = 'Test alert queued for your confirmed addresses. It should arrive within about two minutes. Check your spam folder too.';
/** Always on the page, not only in a popup: mail from a new sender often lands in spam. */
export const SPAM_HINT = 'No email from us? Check your spam folder and press “Not spam”, so the next ones reach your inbox.';
export const NO_CONFIRMED = 'No address is confirmed yet, so a test alert has nowhere to go. Confirm an address first.';

/** Text for a failed request. A rate limit gets its own wording and a wait time when the server gave one. */
export function alertErrorText(error) {
  if (error?.code === 'rate_limited' || error?.status === 429) {
    const wait = Number(error.retryAfterSeconds);
    return wait > 0 ? `Too many tries. Wait about ${Math.ceil(wait)} seconds, then try once.` : 'Too many tries. Wait a minute, then try once.';
  }
  return error?.message || 'Something went wrong. Try again.';
}

export const hasConfirmedRecipient = items => Array.isArray(items) && items.some(item => item?.status === 'verified' && !item.suppressed);
