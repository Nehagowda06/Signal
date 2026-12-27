import {
  fixGuide, PRODUCT, scrubText, signMuteToken, signVerifyToken,
  type Basis, type Confidence, type EmailMessage, type EnvKind, type IncidentKind, type MailKind, type Severity,
} from '@signal/shared';

// Email rendering. Rules (I10, I11, I3):
//  - SUBJECT = fixed templates only. Never any customer/untrusted text (an owner could otherwise write our mail).
//  - Untrusted text (project name, subject key, evidence) appears in the BODY only, scrubbed at snapshot time AND
//    HTML-escaped here; CR/LF/control already removed (scrubText), so nothing can inject headers or markup.
//  - Evidence vs Hypothesis stay labeled; we never claim what the data lack.
//  - No payload, no secrets. Verification mail goes to someone who has not agreed yet: only the project name (stripped of
//    anything a mail app could turn into a link) and the inviter's sign-in address come from a customer.
// The body is a pure function of (snapshot, recipient, config): a retry renders the SAME bytes (provider idempotency).

export interface AlertSnapshot {
  v: 1;
  project: string;
  env: EnvKind;
  kind: IncidentKind | null;
  subject: string;
  severity: Severity | null;
  basis: Basis | null;
  confidence: Confidence | null;
  count: number;
  firstSeen: string | null;
  lastSeen: string | null;
  resolvedBy: 'auto' | 'user' | null;
  evidence: Record<string, string | number | boolean | null>;
}

export interface RenderContext {
  publicApiUrl: string;
  dashboardUrl: string;
  tokenSecret: string;
  recipient: { id: string; nonce: string };
  projectId: string;
  /** Verification mail only: sign-in address of whoever added the recipient. */
  inviter?: string | null;
}

// Subject + heading: fixed per KIND (never per classified code, which derives from customer-controlled evidence).
// The body text (what happened, possible causes, steps) comes from the P1.8 fix guide.
const LABEL: Record<IncidentKind, string> = {
  failed: 'Webhook handler failed',
  signature_invalid: 'Webhook signature check failed',
  unverified: 'Webhook handled without signature verification',
  double_processed: 'Event processed more than once',
  incomplete: 'Webhook handler never finished',
  slow: 'Webhook handler is close to the provider timeout',
  env_mismatch: 'Test/live mode mismatch',
  outbound_no_timeout: 'Outbound call without a timeout',
  outbound_timeout: 'Outbound call timed out',
  outbound_http_error: 'Outbound call returned an error',
  outbound_slow: 'Outbound call is slow',
  monitor_down: 'API monitor reports your API as down',
  payment_not_applied: 'Webhook finished but a required step did not run',
  env_var_missing: 'A setting your function needs is not set',
  env_public_secret: 'A secret may be visible in the browser',
  config_url_suspect: 'An address in your settings looks wrong',
  cors_misconfig: 'Your API would refuse calls from your site (CORS)',
  oauth_config_inconsistent: 'Your sign-in redirect settings do not match',
  route_errors: 'One of your API routes is failing',
  route_slow: 'An API route is close to its time limit',
  route_incomplete: 'An API request started and never finished',
  auth_failure_spike: 'Sign-in is being refused far more than usual',
  response_inconsistent: 'An API route answers in two different shapes',
  third_party_unexpected: 'An outside API is answering unexpectedly',
  email_status_not_applied: 'An email status was reported but not recorded',
};

export const kindLabel = (kind: IncidentKind): string => LABEL[kind];

const ENV_LABEL: Record<EnvKind, string> = { live: 'LIVE', test: 'TEST' };

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Text for the HTML part. Mail apps turn bare hosts, addresses and URLs into links on their own, and some of this text comes from
 * a customer, so each separator sits in its own <span>: it reads and copies the same, and only our buttons are links.
 * No invisible characters (zero-width space etc.): spam filters treat those inside an address as phishing.
 */
export const htmlText = (s: string): string => escapeHtml(s).replace(/(?<=[\p{L}\p{N}])([.@:])(?=[\p{L}\p{N}/])/gu, '<span>$1</span>');

const FONT = 'font-family:Arial,Helvetica,sans-serif';

/** A real button in Gmail and Outlook: they keep tables + inline styles and drop anything else. `url` is always ours. */
function button(label: string, url: string, look: 'main' | 'quiet'): string {
  const main = look === 'main';
  const link = main ? 'padding:13px 26px;font-size:15px;color:#ffffff;border:1px solid #0044cc' : 'padding:8px 14px;font-size:12px;color:#55544e;border:1px solid #cfcec7';
  return `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="${main ? '#0044cc' : '#ffffff'}" style="border-radius:6px">` +
    `<a href="${escapeHtml(url)}" style="${FONT};display:inline-block;font-weight:bold;text-decoration:none;border-radius:6px;${link}">${escapeHtml(label)}</a></td></tr></table>`;
}

/** The card every mail shares, as a complete HTML document (a bare fragment scores as spam). `content` and `footer` are already escaped HTML. */
function card(heading: string, content: string, footer: string): string {
  return [
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(heading)}</title></head><body style="margin:0">`,
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8f8f5"><tr><td align="center" style="padding:32px 16px">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e3dd;border-radius:8px"><tr><td align="left" style="padding:32px">',
    `<p style="${FONT};margin:0 0 24px;font-size:18px;font-weight:bold;color:#0044cc">${escapeHtml(PRODUCT.name)}</p>`,
    `<h1 style="${FONT};margin:0 0 16px;font-size:22px;line-height:1.3;color:#191917">${escapeHtml(heading)}</h1>`,
    content,
    `<div style="margin-top:28px;padding-top:20px;border-top:1px solid #e4e3dd">${footer}</div>`,
    '</td></tr></table></td></tr></table></body></html>',
  ].join('');
}

/** Scrub again at render: even a tampered snapshot cannot carry control chars into the mail. */
const clean = (s: string, max = 200): string => scrubText(s, max);

interface Body {
  heading: string;
  lines: string[];
  link: { text: string; url: string } | null;
  footer: string[];
}

/** Names the project and environment, so the console opens on what the mail is about. Ids only, no secrets. */
const dashboardLink = (ctx: RenderContext, env: EnvKind) => ({ text: 'Open dashboard', url: `${ctx.dashboardUrl}/app/incidents?project=${encodeURIComponent(ctx.projectId)}&env=${env}` });

function bodyOf(kind: MailKind, s: AlertSnapshot, ctx: RenderContext): Body {
  const env = ENV_LABEL[s.env];
  if (kind === 'test') {
    return {
      heading: 'Test alert',
      lines: [`This is a test alert for the ${env} environment. If you can read it, alerts reach this address.`, `Project: ${clean(s.project, 80)}`],
      link: dashboardLink(ctx, s.env),
      footer: [],
    };
  }
  if (s.kind === null) throw new Error('alert snapshot without incident kind');
  const label = LABEL[s.kind];
  const lines: string[] = [`Environment: ${env}`, `Project: ${clean(s.project, 80)}`, `Where: ${clean(s.subject)}`];
  if (kind === 'resolved') {
    lines.push('', `Recovered: ${label}.`, s.resolvedBy === 'user' ? 'You marked this incident as resolved.' : 'Signal saw the problem stop (automatic).');
    if (s.count > 0) lines.push(`It was seen ${s.count} time${s.count === 1 ? '' : 's'}.`);
    return { heading: `Recovered: ${label}`, lines, link: dashboardLink(ctx, s.env), footer: [] };
  }
  const g = fixGuide({ kind: s.kind, evidence: s.evidence });
  lines.push('', `Severity: ${s.severity ?? 'unknown'}`, `Problem code: ${g.code}`, `What happened (evidence): ${g.observed}`);
  if (g.causes.length > 0) lines.push('Possible causes (hypotheses, not confirmed):', ...g.causes.map((c, n) => `  ${n + 1}. ${c}`));
  else if (s.basis === 'hypothesis') lines.push('Possible cause (hypothesis, not confirmed): the data cannot confirm the cause.');
  if (g.evidence.length > 0) lines.push('', 'Details reported by your app (untrusted data, shown as text):', ...g.evidence.map((e) => `  ${e.label}: ${e.value}`));
  lines.push('', `Seen ${s.count} time${s.count === 1 ? '' : 's'}${s.firstSeen === null ? '' : `, first at ${clean(s.firstSeen, 40)}`}${s.lastSeen === null ? '' : `, last at ${clean(s.lastSeen, 40)}`} (UTC).`);
  lines.push('', 'Recommended action:', ...g.steps.map((x, n) => `  ${n + 1}. ${x}`));
  return { heading: label, lines, link: dashboardLink(ctx, s.env), footer: [] };
}

const INVITE_NAME_MAX = 60;

/**
 * Project name for someone who has NOT agreed to hear from us yet. Letters, digits and plain punctuation only: no dot, slash,
 * colon or @, so a mail app has nothing to turn into a link, and no phone-length number. A name cannot become an advert.
 */
export function inviteProject(name: string): string {
  const plain = scrubText(name, 200).replace(/[^\p{L}\p{M}\p{N} _'&()+-]/gu, ' ').replace(/(?:\d[ _()+-]*){7,}/g, ' ').replace(/\s+/g, ' ').trim();
  return Array.from(plain).slice(0, INVITE_NAME_MAX).join('').trim();
}

/** The inviter's sign-in address (Supabase Auth confirmed it). Anything unusual is left out rather than cleaned up. */
export function inviteSender(email: string | null): string | null {
  return email !== null && email.length <= 254 && /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(email) ? email : null;
}

/**
 * Verification mail: who asked, for which project, one button. The only two values from a customer are the guarded ones above;
 * subject and all other text are fixed.
 */
async function verifyMail(s: AlertSnapshot, ctx: RenderContext): Promise<Omit<EmailMessage, 'to'>> {
  const url = `${ctx.publicApiUrl}/v1/alerts/verify?token=${await signVerifyToken(ctx.tokenSecret, ctx.recipient.id, ctx.recipient.nonce)}`;
  const project = inviteProject(s.project);
  const sender = inviteSender(ctx.inviter ?? null);
  const intro = `${sender ?? 'Someone'} wants to send ${PRODUCT.name} alerts${project === '' ? '' : ` for the project "${project}"`} to this email address.`;
  const about = `${PRODUCT.name} watches an app's webhooks and APIs, and sends an email when something breaks.`;
  const safety = 'Nothing is sent until you confirm, and you can stop at any time. If you did not expect this, ignore this email.';
  const facts: [string, string][] = [...(project === '' ? [] : [['Project', project] as [string, string]]), ...(sender === null ? [] : [['Invited by', sender] as [string, string]])];
  const text = [intro, '', about, '', ...facts.map(([k, v]) => `${k}: ${v}`), ...(facts.length > 0 ? [''] : []), 'To confirm, open this link:', url, '', safety].join('\n');
  const para = (t: string, size: number, color: string): string => `<p style="${FONT};margin:0 0 16px;font-size:${size}px;line-height:1.6;color:${color}">${htmlText(t)}</p>`;
  const row = ([k, v]: [string, string]): string => `<tr><td style="${FONT};padding:6px 16px 6px 0;font-size:13px;color:#64635d">${k}</td><td style="${FONT};padding:6px 0;font-size:14px;font-weight:bold;color:#191917">${htmlText(v)}</td></tr>`;
  const html = card('You are invited to get alerts', [
    para(intro, 15, '#33322e'), para(about, 14, '#64635d'),
    facts.length === 0 ? '' : `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px">${facts.map(row).join('')}</table>`,
    button('Confirm email address', url, 'main'),
  ].join(''), para(safety, 12, '#64635d'));
  return { subject: `[${PRODUCT.name}] Confirm your alert email address`, text, html };
}

/** The caller adds `to` (the address never lives in the snapshot). */
export async function renderMail(kind: MailKind, snapshot: AlertSnapshot, ctx: RenderContext): Promise<Omit<EmailMessage, 'to'>> {
  if (kind === 'verify') return verifyMail(snapshot, ctx);
  const b = bodyOf(kind, snapshot, ctx);
  const muteUrl = `${ctx.publicApiUrl}/v1/alerts/mute?token=${await signMuteToken(ctx.tokenSecret, ctx.recipient.id)}`;
  const env = ENV_LABEL[snapshot.env];
  const subject = kind === 'test'
    ? `[${PRODUCT.name}] Test alert`
    : kind === 'resolved'
      ? `[${PRODUCT.name}] ${env} recovered: ${snapshot.kind === null ? 'incident' : kindLabel(snapshot.kind)}`
      : `[${PRODUCT.name}] ${env} alert: ${snapshot.kind === null ? 'incident' : kindLabel(snapshot.kind)}`;
  const why = `You get this email because this address was confirmed for ${PRODUCT.name} alerts.`;
  const footerText = `Stop emails to this address: ${muteUrl}`;
  const text = [b.heading, '='.repeat(Math.min(b.heading.length, 60)), ...b.lines, ...(b.link ? ['', `${b.link.text}: ${b.link.url}`] : []), '', '--', why, footerText].join('\n');
  const html = card(b.heading, [
    `<p style="margin:0 0 16px"><span style="${FONT};font-size:12px;font-weight:bold;color:#33322e;background:${snapshot.env === 'live' ? '#fee2e2' : '#e0f2fe'};padding:3px 8px;border-radius:4px">${env}</span></p>`,
    `<div style="${FONT};margin:0 0 24px;font-size:14px;line-height:1.6;color:#33322e;white-space:pre-wrap">${htmlText(b.lines.join('\n'))}</div>`,
    b.link ? button(b.link.text, b.link.url, 'main') : '',
  ].join(''), `<p style="${FONT};margin:0 0 12px;font-size:12px;line-height:1.6;color:#64635d">${why}</p>${button('Stop emails to this address', muteUrl, 'quiet')}`);
  return {
    subject, text, html,
    headers: { 'List-Unsubscribe': `<${muteUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}
