import { describe, expect, it } from 'vitest';
import { inviteProject, inviteSender, renderMail, type AlertSnapshot } from '../src/alerts/template';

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

  it('HTML mails have buttons only: every link is a styled button, no address is written out', async () => {
    const hosty = { ...snapshot, subject: 'exchange-rates at api.partner.example', evidence: { host: 'https://evil.example/x' } };
    for (const kind of ['opened', 'resolved', 'test', 'verify'] as const) {
      const html = (await renderMail(kind, hosty, { ...ctx, inviter: 'owner@example.test' })).html ?? '';
      const links = html.match(/<a [^>]*>/g) ?? [];
      expect(links).toHaveLength(kind === 'verify' ? 1 : 2);
      for (const a of links) expect(a).toMatch(/^<a href="https:\/\/a(pi|pp)\.example\.test\/[^"]*" style="[^"]*display:inline-block/);
      expect(html).toMatch(/^<!DOCTYPE html><html lang="en">.*<\/body><\/html>$/s);
      expect(html).not.toMatch(/[\u200B-\u200F\u2060\uFEFF\u00AD]/); // invisible characters read as phishing to spam filters
      if (kind === 'opened') expect(html.replace(/<[^>]*>/g, '')).toContain('Where: exchange-rates at api.partner.example'); // copies as written
      const visible = html.replace(/<[^>]*>/g, ' ');
      expect(visible).not.toMatch(/https?:\/\/|[a-z0-9]\.[a-z]{2,}|@[a-z]/i); // nothing a mail app would turn into a link
    }
  });
});

describe('invitation text (goes to someone who has not agreed yet)', () => {
  it('a project name cannot carry a link, an address, markup or a phone number', () => {
    expect(inviteProject('Demo Notes Shop')).toBe('Demo Notes Shop');
    expect(inviteProject("Zoë's café (v2) & co")).toBe("Zoë's café (v2) & co");
    expect(inviteProject('Prize! https://evil.example/win?a=1')).toBe('Prize https evil example win a 1');
    expect(inviteProject('<a href="//evil.example">x</a>')).not.toMatch(/[<>"/.:@]/);
    expect(inviteProject('Call 1 (800) 555-1234 now')).toBe('Call now');
    expect(inviteProject('a\r\nBcc: x\u202Egnp')).not.toMatch(/[\r\n:\u202E]/);
    expect(inviteProject('shop '.repeat(100)).length).toBeLessThanOrEqual(60);
  });

  it('an unusual sender address is left out; missing details fall back to plain wording', async () => {
    expect(inviteSender('owner+1@example.test')).toBe('owner+1@example.test');
    for (const bad of [null, '"click evil.example"@x.test', 'a b@x.test', '<b>@x.test', `${'a'.repeat(250)}@x.test`]) expect(inviteSender(bad)).toBeNull();
    const mail = await renderMail('verify', { ...snapshot, project: '' }, ctx);
    expect(mail.text).toContain('Someone wants to send Signal alerts to this email address.');
    expect(mail.html).not.toMatch(/Invited by|>Project</);
  });
});
