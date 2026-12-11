import { describe, expect, it } from 'vitest';
import { PermanentError, TransientError } from '../src';

describe('errors', () => {
  it('classifies and maps status', () => {
    const t = new TransientError('not_ready');
    const p = new PermanentError('invalid_request', { cause: new Error('inner') });
    expect([t.retryable, t.httpStatus, t.name]).toEqual([true, 503, 'TransientError']);
    expect([p.retryable, p.httpStatus]).toEqual([false, 400]);
    expect(p.cause).toBeInstanceOf(Error);
    expect(p.safeMessage).toBe('Invalid request');
  });
});
