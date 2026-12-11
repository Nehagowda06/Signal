import { EmailSendError, type EmailMessage, type EmailSender, type EmailSendResult } from '@signal/shared';

// Email provider client (Resend REST, free tier). Plain HTTPS + JSON: no SDK dependency.
// The ONLY egress of the worker and its URL is OUR config (RESEND_API_URL), never customer input — hence the single
// eslint exception for `fetch` on this file (I9 concerns customer-supplied URLs → safeFetch, P1.7).
// Errors carry fixed text only: never the API key, the address, or the provider's response body.

const MAX_REPLY_BYTES = 64 * 1024;
const MAX_RETRY_AFTER_MS = 3_600_000;

export interface ResendOptions {
  apiUrl: string;
  apiKey: string;
  /** Formatted `Name <addr>`. */
  from: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

interface ByteReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
}

/** Bounded read: a hostile/buggy reply cannot make us buffer without limit. */
async function readCapped(res: Response): Promise<string> {
  const body = res.body as { getReader(): ByteReader } | null;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || value === undefined) break;
    total += value.byteLength;
    if (total > MAX_REPLY_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function retryAfterMs(res: Response): number | undefined {
  const h = res.headers.get('retry-after');
  if (h === null || !/^\d{1,6}$/.test(h)) return undefined;
  return Math.min(Number(h) * 1000, MAX_RETRY_AFTER_MS);
}

export function createResendSender(o: ResendOptions): EmailSender {
  const doFetch = o.fetchImpl ?? fetch;
  return {
    async send(m: EmailMessage): Promise<EmailSendResult> {
      let res: Response;
      try {
        res = await doFetch(`${o.apiUrl}/emails`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${o.apiKey}`,
            'content-type': 'application/json',
            ...(m.idempotencyKey === undefined ? {} : { 'idempotency-key': m.idempotencyKey }),
          },
          body: JSON.stringify({
            from: o.from, to: [m.to], subject: m.subject, text: m.text,
            ...(m.html === undefined ? {} : { html: m.html }),
            ...(m.headers === undefined ? {} : { headers: m.headers }),
          }),
          signal: AbortSignal.timeout(o.timeoutMs),
          redirect: 'error',
        });
      } catch (err) {
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        throw new EmailSendError('transient', timedOut ? 'email provider timeout' : 'email provider unreachable');
      }
      let body: string;
      try {
        body = await readCapped(res);
      } catch {
        throw new EmailSendError('transient', 'email provider reply interrupted');
      }
      if (res.ok) {
        let id: string | null = null;
        try {
          const j: unknown = JSON.parse(body);
          const v = typeof j === 'object' && j !== null ? (j as Record<string, unknown>).id : undefined;
          if (typeof v === 'string') id = v.slice(0, 200);
        } catch {
          // 2xx = accepted. An unreadable body only loses the provider id.
        }
        return { providerId: id };
      }
      const s = res.status;
      if (s === 429) throw new EmailSendError('rate_limited', 'email provider rate limit', retryAfterMs(res));
      // 401/403 = OUR credentials/domain (not the customer's fault): outage-like → queue until fixed. 408/409 = timeout /
      // idempotent request still in flight. 5xx = provider.
      if (s >= 500 || s === 401 || s === 403 || s === 408 || s === 409) throw new EmailSendError('transient', `email provider status ${s}`);
      throw new EmailSendError('permanent', `email provider rejected the message (status ${s})`);
    },
  };
}
