import { describe, expect, it, vi } from 'vitest';
import { createdByAttempt, describeFailure } from '../src/lib/action';
import { createRequest } from '../src/lib/http';

describe('changes that wait for the server', () => {
  it('a timeout or lost connection means "may have happened"; a refusal does not', () => {
    expect(describeFailure({ code: 'timeout', message: 'slow' }).uncertain).toBe(true);
    expect(describeFailure({ code: 'network_error' }).uncertain).toBe(true);
    expect(describeFailure({ code: 'limit_reached', message: 'full' })).toEqual({ text: 'full', uncertain: false });
  });

  it('finds only the key this attempt made, never an older one with the same name', () => {
    const items = [{ id: 'old', label: 'server' }, { id: 'gone', label: 'server', revokedAt: 'x' }, { id: 'new', label: 'server' }];
    expect(createdByAttempt(items, 'server', new Set(['old']))?.id).toBe('new');
    expect(createdByAttempt(items, 'server', new Set(['old', 'new']))).toBeNull();
    expect(createdByAttempt(items, 'other', new Set())).toBeNull();
  });

  it('the request boundary names a timeout as such', async () => {
    const request = createRequest({ baseUrl: 'https://api.test', getToken: async () => null, fetchImpl: vi.fn().mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' })) });
    await expect(request('POST', '/x')).rejects.toMatchObject({ code: 'timeout' });
  });
});
