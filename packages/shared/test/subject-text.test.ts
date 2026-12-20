import { describe, expect, it } from 'vitest';
import { subjectText } from '../src';

describe('incident subject shown to people', () => {
  it('keeps the outside API name and host, which the email rule would otherwise hide', () => {
    expect(subjectText('third_party_unexpected', 'rates@example.com')).toBe('rates at example.com');
    expect(subjectText('third_party_unexpected', 'resend.send@api.resend.com')).toBe('resend.send at api.resend.com');
  });

  it('still hides a real address inside the name, and leaves every other kind to the usual scrubbing', () => {
    expect(subjectText('third_party_unexpected', 'jane@corp.com@api.example.com')).toBe('[email] at api.example.com');
    expect(subjectText('failed', 'jane@corp.com')).toBe('[email]');
    expect(subjectText('route_errors', 'production:POST /api/pay')).toBe('production:POST /api/pay');
  });
});
