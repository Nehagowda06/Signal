import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PAGE_CSP, renderAlertPage } from '../src/routes/alert-page';

describe('alert link pages', () => {
  const styleOf = (html: string): string => /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';

  it('CSP pins the exact inline style by hash and stays strict', () => {
    const html = renderAlertPage({ kind: 'confirm', title: 'T', message: 'M', button: 'Go' });
    const hash = createHash('sha256').update(styleOf(html)).digest('base64');
    expect(PAGE_CSP).toContain(`style-src 'sha256-${hash}'`);
    expect(PAGE_CSP).toContain("default-src 'none'");
    expect(PAGE_CSP).toContain("frame-ancestors 'none'");
    expect(PAGE_CSP).not.toContain('unsafe-inline');
    expect(html).not.toContain('<script');
    expect(html).not.toMatch(/\son\w+=/i);
  });

  it('confirm page has a POST button and no link; success page has a link and no form', () => {
    const confirm = renderAlertPage({ kind: 'confirm', title: 'Confirm', message: 'M', button: 'Confirm address' });
    expect(confirm).toContain('<form method="post" action="">');
    expect(confirm).not.toContain('<a ');
    const done = renderAlertPage({ kind: 'success', title: 'Done', message: 'M', link: { href: 'https://app.example.com/app/settings#notifications', label: 'Open your dashboard' } });
    expect(done).toContain('href="https://app.example.com/app/settings#notifications"');
    expect(done).not.toContain('<form');
  });

  it('escapes every dynamic value', () => {
    const html = renderAlertPage({ kind: 'error', title: '<b>"x"</b>', message: "<img src=x onerror='1'>", link: { href: 'https://a.test/"><script>1</script>', label: '<i>' }, note: '&' });
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>1');
    expect(html).not.toContain('<b>"x"');
    expect(html).toContain('&#38;');
  });
});
