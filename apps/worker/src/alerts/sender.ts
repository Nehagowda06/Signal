import { PRODUCT, type EmailSender, type MailSettings } from '@signal/shared';
import { createResendSender } from './resend';
import { createSmtpSender } from './smtp';

/** Provider selection (EMAIL_PROVIDER). New provider = new variant in MailProvider + a case here. */
export function createEmailSender(mail: MailSettings): EmailSender {
  const from = `${PRODUCT.emailSenderName} <${mail.fromAddress}>`;
  const p = mail.provider;
  switch (p.kind) {
    case 'smtp':
      return createSmtpSender({ host: p.host, port: p.port, user: p.user, pass: p.pass, tls: p.tls, from, timeoutMs: mail.timeoutMs });
    case 'resend':
      return createResendSender({ apiUrl: p.apiUrl, apiKey: p.apiKey, from, timeoutMs: mail.timeoutMs });
  }
}
