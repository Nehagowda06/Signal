// Signature-failure wordings of real verifier libraries. Bundled into the SDK (so: no prose, no imports) and used by the
// server classifier, which documents each source next to its use (fix-classify.ts). One definition for both.

export const SIG_TEXT = {
  stripeMissingHeader: /no stripe-signature header value was provided|unable to extract timestamp and signatures from header/i,
  standardHeaders: /missing required headers|invalid signature headers/i,
  bodyNotRaw: /must be provided as a string or a buffer|_raw_ request body|parsed javascript object/i,
  timestampTolerance: /timestamp[ _]outside[ _](?:the[ _])?tolerance/i,
  svixTimestamp: /(?:message|signature) timestamp too (?:old|new|far in (?:the )?future)/i,
} as const;
export const WEBHOOK_VERIFICATION_ERROR = /webhookverificationerror$/i;

export type SigReason = 'sig_missing_header' | 'sig_body_not_raw' | 'sig_timestamp_tolerance';

/**
 * Runs on the customer's host: a verifier error → a fixed reason code, so the error TEXT never leaves it.
 * null = nothing more specific than "the signature did not match". Input is bounded here.
 */
export function rejectReasonFor(err: { error_class?: string | undefined; error_code?: string | undefined; error_message?: string | undefined }): SigReason | null {
  const text = `${(err.error_code ?? '').slice(0, 80)} ${(err.error_message ?? '').slice(0, 200)}`;
  const cls = (err.error_class ?? '').slice(0, 80);
  if (SIG_TEXT.stripeMissingHeader.test(text) || (WEBHOOK_VERIFICATION_ERROR.test(cls) && SIG_TEXT.standardHeaders.test(text))) return 'sig_missing_header';
  if (SIG_TEXT.bodyNotRaw.test(text)) return 'sig_body_not_raw';
  if (SIG_TEXT.timestampTolerance.test(text) || SIG_TEXT.svixTimestamp.test(text)) return 'sig_timestamp_tolerance';
  return null;
}
