import { describe, expect, it } from 'vitest';
import { renderMail, type AlertSnapshot } from '../src/alerts/template';

const PROJECT = '22468918-99ed-49c6-b539-3244143b8e3a';
const ctx = {
  publicApiUrl: 'https://api.example.test', dashboardUrl: 'https://app.example.test', tokenSecret: 'x'.repeat(48),
  recipient: { id: PROJECT, nonce: PROJECT }, projectId: PROJECT,
};
const snapshot: AlertSnapshot = {
  v: 1, project: 'Acme', env: 'live', kind: 'failed', subject: 'stripe:invoice.paid', severity: 'high', basis: null, confidence: null,
  count: 1, firstSeen: null, lastSeen: null, resolvedBy: null, evidence: {},
};

describe('alert mail link', () => {
  it('names the project and environment, in every mail that links to the console', async () => {
    for (const kind of ['opened', 'resolved', 'test'] as const) {
      const mail = await renderMail(kind, snapshot, ctx);
      expect(mail.text).toContain(`https://app.example.test/app/incidents?project=${PROJECT}&env=live`);
      expect(mail.html).toContain(`href="https://app.example.test/app/incidents?project=${PROJECT}&amp;env=live"`);
    }
  });
});
