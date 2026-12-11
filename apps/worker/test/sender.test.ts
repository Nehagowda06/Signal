import { describe, expect, it } from 'vitest';
import { createEmailSender } from '../src/alerts/sender';
import { MAIL } from './alert-helpers';

describe('email provider selection', () => {
  it('smtp and resend both build a sender (no I/O at construction); the sender interface is the same', () => {
    const smtp = createEmailSender({ ...MAIL });
    const resend = createEmailSender({ ...MAIL, provider: { kind: 'resend', apiUrl: 'https://api.resend.test', apiKey: 'unused-key-123' } });
    for (const s of [smtp, resend]) expect(typeof s.send).toBe('function');
  });
});
