// What a failed change means for the person, and whether it may have happened anyway.
import { alertErrorText } from './alertMessages';

/** `uncertain`: no answer came back, so the change may or may not have been made. */
export function describeFailure(error) {
  return { text: alertErrorText(error), uncertain: error?.code === 'timeout' || error?.code === 'network_error' };
}

/**
 * A key that the attempt created although its answer was lost: a new id with that label. The server has no
 * idempotency key, so this check is what stops "Try again" from making a second key whose twin nobody can read.
 */
export const createdByAttempt = (items, label, knownIds) => items.find(key => key.label === label && !key.revokedAt && !knownIds.has(key.id)) ?? null;
