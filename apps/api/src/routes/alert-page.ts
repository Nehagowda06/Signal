import { createHash } from 'node:crypto';

// The pages our alert emails link to (confirm address, stop emails). Public, no login.
// Static text only: nothing from the request or the database is ever interpolated. The one dynamic value,
// the dashboard link, comes from our own config and is escaped anyway.
// Styles are inline but pinned by hash in the CSP, so the policy stays strict (no 'unsafe-inline', no fonts, no images).

export type PageKind = 'confirm' | 'success' | 'error';

const CSS = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#fafaf8;color:#191917;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:440px;background:#fff;border:1px solid #e5e4de;border-radius:6px;padding:36px 32px;text-align:center;box-shadow:0 1px 2px rgba(25,25,23,.05)}
.mark{width:52px;height:52px;margin:0 auto 20px;border-radius:50%;display:grid;place-items:center;font-size:24px;font-weight:700;line-height:1}
.mark.confirm{background:#e8efff;color:#0044cc}
.mark.success{background:#e6f4ea;color:#1b7a3a}
.mark.error{background:#fdeeea;color:#b3341f}
h1{margin:0 0 10px;font-size:22px;letter-spacing:-.01em}
p{margin:0 0 22px;color:#5d5c57}
button,.link{display:inline-block;min-height:46px;padding:12px 26px;border:0;border-radius:4px;background:#0044cc;color:#fff;font:600 16px system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-decoration:none;cursor:pointer}
button:hover,.link:hover{background:#0038ab}
button:focus-visible,.link:focus-visible{outline:3px solid #9db9f0;outline-offset:2px}
.note{margin:18px 0 0;font-size:13px;color:#8a8984}
@media(max-width:480px){main{padding:28px 20px}button,.link{width:100%}}
`.replace(/\s*\n\s*/g, '');

const CSS_HASH = createHash('sha256').update(CSS).digest('base64');

export const PAGE_CSP = `default-src 'none'; style-src 'sha256-${CSS_HASH}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;

const MARK: Record<PageKind, string> = { confirm: '@', success: '&#10003;', error: '!' };

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export interface AlertPage {
  kind: PageKind;
  title: string;
  message: string;
  /** Label of the single POST button (confirm pages). */
  button?: string;
  /** Where to go next, from our own config. */
  link?: { href: string; label: string };
  /** Small grey line under the content. */
  note?: string;
}

export function renderAlertPage(page: AlertPage): string {
  const form = page.button === undefined ? '' : `<form method="post" action=""><button type="submit">${escapeHtml(page.button)}</button></form>`;
  const link = page.link === undefined ? '' : `<a class="link" href="${escapeHtml(page.link.href)}">${escapeHtml(page.link.label)}</a>`;
  const note = page.note === undefined ? '' : `<p class="note">${escapeHtml(page.note)}</p>`;
  const body = `<div class="mark ${page.kind}" aria-hidden="true">${MARK[page.kind]}</div><h1>${escapeHtml(page.title)}</h1><p>${escapeHtml(page.message)}</p>${form}${link}${note}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(page.title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`;
}
