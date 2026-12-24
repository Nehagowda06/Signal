import {
  fixGuide, PRODUCT, scrubText, signMuteToken, signVerifyToken,
  type Basis, type Confidence, type EmailMessage, type EnvKind, type IncidentKind, type MailKind, type Severity,
} from '@signal/shared';

// Email rendering. Rules (I10, I11, I3):
//  - SUBJECT = fixed templates only. Never any customer/untrusted text (an owner could otherwise write our mail).
//  - Untrusted text (project name, subject key, evidence) appears in the BODY only, scrubbed at snapshot time AND
//    HTML-escaped here; CR/LF/control already removed (scrubText), so nothing can inject headers or markup.
//  - Evidence vs Hypothesis stay labeled; we never claim what the data lack.
//  - No payload, no secrets. Verification mail has NO customer-controlled text at all.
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

/** Verification mail: fixed text + one link. No project name, no inviter: nothing a stranger could author. */
async function verifyMail(ctx: RenderContext): Promise<Omit<EmailMessage, 'to'>> {
  const url = `${ctx.publicApiUrl}/v1/alerts/verify?token=${await signVerifyToken(ctx.tokenSecret, ctx.recipient.id, ctx.recipient.nonce)}`;
  const text = [
    `Someone asked to send ${PRODUCT.name} alerts to this email address.`,
    '', 'To confirm, open this link:', url, '',
    'If you did not expect this, ignore this email: nothing will be sent to you.',
  ].join('\n');
  const html = `<p>Someone asked to send ${PRODUCT.name} alerts to this email address.</p><p><a href="${escapeHtml(url)}">Confirm this address</a></p><p>If you did not expect this, ignore this email: nothing will be sent to you.</p>`;
  return { subject: `[${PRODUCT.name}] Confirm your alert email address`, text, html };
}

/** The caller adds `to` (the address never lives in the snapshot). */
export async function renderMail(kind: MailKind, snapshot: AlertSnapshot, ctx: RenderContext): Promise<Omit<EmailMessage, 'to'>> {
  if (kind === 'verify') return verifyMail(ctx);
  const b = bodyOf(kind, snapshot, ctx);
  const muteUrl = `${ctx.publicApiUrl}/v1/alerts/mute?token=${await signMuteToken(ctx.tokenSecret, ctx.recipient.id)}`;
  const env = ENV_LABEL[snapshot.env];
  const subject = kind === 'test'
    ? `[${PRODUCT.name}] Test alert`
    : kind === 'resolved'
      ? `[${PRODUCT.name}] ${env} recovered: ${snapshot.kind === null ? 'incident' : kindLabel(snapshot.kind)}`
      : `[${PRODUCT.name}] ${env} alert: ${snapshot.kind === null ? 'incident' : kindLabel(snapshot.kind)}`;
  const footerText = `Stop emails to this address: ${muteUrl}`;
  const text = [b.heading, '='.repeat(Math.min(b.heading.length, 60)), ...b.lines, ...(b.link ? ['', `${b.link.text}: ${b.link.url}`] : []), '', '--', footerText].join('\n');
  const html = [
    `<h2>${escapeHtml(b.heading)}</h2>`,
    `<span style="background:${snapshot.env === 'live' ? '#fee2e2' : '#e0f2fe'};padding:2px 6px;border-radius:4px">${env}</span>`,
    '<pre style="font-family:inherit;white-space:pre-wrap">' + escapeHtml(b.lines.join('\n')) + '</pre>',
    b.link ? `<p><a href="${escapeHtml(b.link.url)}">${escapeHtml(b.link.text)}</a></p>` : '',
    `<hr><p style="font-size:12px"><a href="${escapeHtml(muteUrl)}">Stop emails to this address</a></p>`,
  ].join('');
  return {
    subject, text, html,
    headers: { 'List-Unsubscribe': `<${muteUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}
