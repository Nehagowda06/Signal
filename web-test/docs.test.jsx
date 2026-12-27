import { readdirSync, readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { ALERT_DEFAULT_LIVE_KINDS, defaultAlertEnabled } from '../packages/shared/src/alerts';
import { INCIDENT_KINDS } from '../packages/shared/src/detect';
import DocsGuide from '../src/components/DocsGuide';
import { SPAM_HINT, TEST_QUEUED, ADDED, RESENT } from '../src/lib/alertMessages';
import { authRules } from '../src/lib/config';
import { DOC_SECTIONS, FAQ } from '../src/lib/docsContent';

vi.mock('../src/lib/api', () => ({ api: {} }));
vi.mock('../src/lib/auth', () => ({}));

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const sourcesIn = dir => readdirSync(new URL(`../${dir}/`, import.meta.url)).filter(name => /\.jsx?$/.test(name) && !/docsContent|DocsGuide/.test(name)).map(name => read(`${dir}/${name}`));
const dashboard = ['src/pages', 'src/components', 'src/components/console', 'src/lib'].flatMap(sourcesIn).join('\n') + read('apps/worker/src/alerts/template.ts');
const guide = JSON.stringify([DOC_SECTIONS, FAQ]);
const limit = name => Number(new RegExp(`${name}: int\\([\\d_]+, [\\d_]+, ([\\d_]+)\\)`).exec(read('packages/shared/src/config.ts'))[1].replaceAll('_', ''));

describe('user guide', () => {
  const html = renderToStaticMarkup(<MemoryRouter><DocsGuide/></MemoryRouter>);

  it('shows every section and question, with a working contents list and the questions last', () => {
    for (const { id, title } of DOC_SECTIONS) {
      expect(html).toContain(`id="${id}"`);
      expect(html).toContain(`href="#${id}"`);
      expect(title).not.toBe('');
    }
    expect(new Set(DOC_SECTIONS.map(item => item.id)).size).toBe(DOC_SECTIONS.length);
    expect(html.match(/<details>/g)).toHaveLength(FAQ.length);
    expect(html.lastIndexOf('<article')).toBeLessThan(html.indexOf('id="faq"'));
  });

  it('names buttons exactly as the dashboard does', () => {
    // Not ours: Gmail's button, and the words the setup page builds from the chosen environment.
    const elsewhere = ['Not spam', 'Create test key'];
    const quoted = [...guide.matchAll(/“([^”]+)”/g)].map(match => match[1]).filter(text => !elsewhere.includes(text));
    expect(quoted.length).toBeGreaterThan(10);
    for (const text of new Set(quoted)) expect(dashboard.toLowerCase(), text).toContain(text.toLowerCase());
    expect(dashboard).toContain('Create {environment} key');
  });

  it('gives the limits the server really uses', () => {
    expect(guide).toContain(`up to ${limit('ALERT_MAX_RECIPIENTS_PER_PROJECT')}.`);
    expect(guide).toContain(`within ${limit('ALERT_VERIFY_TTL_MS') / 3_600_000} hours`);
    expect(guide).toContain(`up to ${limit('ALERT_VERIFY_MAX_PER_DAY')} confirmation emails a day`);
    expect(guide).toContain(`Events are kept for ${limit('RETENTION_DAYS')} days and resolved incidents for ${limit('RETENTION_INCIDENT_DAYS')}`);
    expect(limit('ALERT_COOLDOWN_MS')).toBe(3_600_000); // "in the last hour"
    expect(guide).toContain(`${authRules.codeLength}-digit code`);
    expect(guide).toContain(`works for ${authRules.codeMinutes} minutes`);
    expect(INCIDENT_KINDS.some(kind => defaultAlertEnabled('test', kind))).toBe(false); // "off here until you turn them on"
    expect(ALERT_DEFAULT_LIVE_KINDS.length).toBeGreaterThan(INCIDENT_KINDS.length / 2); // "most alert emails are on"
  });
});

describe('every screen that sends an email says where else to look', () => {
  it('alert addresses, sign-up code and reset code', () => {
    for (const text of [ADDED, RESENT, TEST_QUEUED, SPAM_HINT]) expect(text).toMatch(/spam folder/i);
    expect(read('src/components/console/AlertRecipients.jsx')).toContain('{SPAM_HINT}');
    expect(read('src/pages/AuthCode.jsx').match(/Check your spam folder/g)).toHaveLength(4);
  });
});
