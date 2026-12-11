import { createTransport } from 'nodemailer';
import { EmailSendError, type EmailMessage, type EmailSender, type EmailSendResult, type SmtpTls } from '@signal/shared';

// Email provider client: SMTP via Nodemailer (MVP = Gmail smtp.gmail.com:587 STARTTLS + App Password).
// Host and credentials are OUR config only, never customer input. TLS is mandatory outside dev/test: STARTTLS is
// REQUIRED (no silent plaintext fallback), so credentials never cross the wire unencrypted.
// Errors carry fixed text only: never the password, the address, or the server's reply text.
// SMTP has no idempotency key: a crash between "server accepted" and "marked sent" can send the SAME message twice
// (at-least-once). Mitigation: deterministic Message-ID from the outbox id, so a duplicate is the same message.

export interface SmtpOptions {
  host: string;
  port: number;
  user: string;
  pass: string;
  tls: SmtpTls;
  /** Formatted `Name <addr>`. */
  from: string;
  timeoutMs: number;
  /** Test seam: replaces the real transport. */
  transport?: SmtpTransport;
}

/** The only part of the Nodemailer transporter we use. */
export interface SmtpTransport {
  sendMail(m: Record<string, unknown>): Promise<unknown>;
}

const SMTP_RATE_RETRY_MS = 3_600_000;
const TRANSIENT_CODES = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNRESET', 'ECONNREFUSED', 'EAUTH', 'ETLS', 'ESTARTTLS']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Transport options. Debug/logger stay OFF: Nodemailer's debug output would print the AUTH exchange. */
export function smtpTransportOptions(o: Pick<SmtpOptions, 'host' | 'port' | 'user' | 'pass' | 'tls' | 'timeoutMs'>): Record<string, unknown> {
  return {
    host: o.host,
    port: o.port,
    secure: o.tls === 'implicit',
    ...(o.tls === 'starttls' ? { requireTLS: true } : {}),
    ...(o.tls === 'none' ? { ignoreTLS: true } : {}),
    auth: { user: o.user, pass: o.pass },
    connectionTimeout: o.timeoutMs,
    greetingTimeout: o.timeoutMs,
    socketTimeout: o.timeoutMs,
    dnsTimeout: o.timeoutMs,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/** The race already reported this send as timed out; a later rejection must not become an unhandled rejection. */
function lateFailure(): void {
  return undefined;
}

function field(err: unknown, key: string): unknown {
  return typeof err === 'object' && err !== null ? (err as Record<string, unknown>)[key] : undefined;
}

/** Map a Nodemailer/SMTP failure to our classes. Never reads err.message into the result (it can hold addresses). */
export function classifySmtpError(err: unknown): EmailSendError {
  const code = field(err, 'code');
  const rc = field(err, 'responseCode');
  const response = field(err, 'response');
  const responseCode = typeof rc === 'number' ? rc : undefined;
  // Gmail daily quota (5.4.5) is a 550: retrying soon cannot work, but the mail is not bad → defer, don't dead-letter.
  if (typeof response === 'string' && /\b5\.4\.5\b/.test(response)) return new EmailSendError('rate_limited', 'smtp sending quota reached', SMTP_RATE_RETRY_MS);
  if (responseCode === 421 || responseCode === 450 || responseCode === 451 || responseCode === 452 || responseCode === 454) {
    return new EmailSendError('transient', `smtp temporary failure (${responseCode})`);
  }
  // Our credentials/config (535, EAUTH) = outage-like: queue until fixed. Never the customer's fault (I11).
  if (code === 'EAUTH') return new EmailSendError('transient', 'smtp authentication failed');
  if (typeof code === 'string' && TRANSIENT_CODES.has(code)) {
    return new EmailSendError('transient', code === 'ETIMEDOUT' ? 'smtp timeout' : 'smtp connection failed');
  }
  if (code === 'EENVELOPE' || (responseCode !== undefined && responseCode >= 500)) {
    return new EmailSendError('permanent', `smtp rejected the message${responseCode === undefined ? '' : ` (${responseCode})`}`);
  }
  return new EmailSendError('transient', 'smtp send failed');
}

export function createSmtpSender(o: SmtpOptions): EmailSender {
  const transport: SmtpTransport = o.transport ?? createTransport(smtpTransportOptions(o));
  const domain = o.from.slice(o.from.lastIndexOf('@') + 1).replace(/[^A-Za-z0-9.-]/g, '');
  return {
    async send(m: EmailMessage): Promise<EmailSendResult> {
      const messageId = m.idempotencyKey !== undefined && UUID.test(m.idempotencyKey) && domain.length > 0
        ? `<${m.idempotencyKey}@${domain}>`
        : undefined;
      let timer: NodeJS.Timeout | undefined;
      // Nodemailer timeouts are per-phase/inactivity; this bounds the WHOLE send.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(new EmailSendError('transient', 'smtp timeout')); }, o.timeoutMs);
      });
      try {
        const sent = transport.sendMail({
          from: o.from, to: m.to, subject: m.subject, text: m.text,
          ...(m.html === undefined ? {} : { html: m.html }),
          ...(m.headers === undefined ? {} : { headers: m.headers }),
          ...(messageId === undefined ? {} : { messageId }),
        });
        sent.catch(lateFailure);
        await Promise.race([sent, deadline]);
        // SMTP returns no provider-side id we can trust; our own Message-ID is derivable from the outbox id.
        return { providerId: null };
      } catch (err) {
        throw err instanceof EmailSendError ? err : classifySmtpError(err);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
