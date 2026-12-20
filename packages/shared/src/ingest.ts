import { z } from 'zod';
import { DEPLOY_ENVS, URL_SCHEMES } from './config-checks';
import { expectRecord, requestRecord } from './requests';

// Ingest = ALLOWLIST schema (I3). Unknown fields are STRIPPED (zod default) and counted, never rejected:
// old SDK copies live forever in pasted code. Every string is pattern-bound: nothing free-form except error.message.
export const PROVIDER_RE = /^(stripe|resend|github|custom:[a-z0-9][a-z0-9_-]{0,39})$/;
export const INGEST_LIMITS = { maxBatch: 25, maxSteps: 20, maxCalls: 50, maxErrorMessage: 500, maxMs: 3_600_000 } as const;
/** Environment-variable NAMES a function checks (P2.5): per report, and distinct names kept per environment. Values never travel. */
export const CONFIG_LIMITS = { maxNamesPerReport: 50, maxNamesPerEnvironment: 200, nameMax: 100, maxUrlsPerReport: 20, maxUrlsPerEnvironment: 100 } as const;
export const CONFIG_NAME_RE = new RegExp(`^[A-Za-z_][A-Za-z0-9_]{0,${CONFIG_LIMITS.nameMax - 1}}$`);

const id = z.string().regex(/^[A-Za-z0-9_\-:.]{1,100}$/);
const slug = (max: number) => z.string().regex(new RegExp(`^[a-z0-9_.:\\-]{1,${max}}$`));
const ms = z.number().int().min(0).max(INGEST_LIMITS.maxMs);
const count = z.number().int().min(0).max(2_147_483_647);
const uuid = z.uuid();
const provider = z.string().regex(PROVIDER_RE);
const httpStatus = z.number().int().min(100).max(599);

const sdk = z.object({
  version: z.string().regex(/^[A-Za-z0-9._+-]{1,32}$/),
  runtime: z.string().regex(/^[a-z0-9._-]{1,32}$/),
  instance: uuid, // per-process UUID: lets sdk_health counters merge by max, not double count
});
const base = { delivery_id: uuid, provider };
const error = z.object({
  code: slug(64).optional(),
  class: z.string().regex(/^[A-Za-z0-9_.]{1,64}$/).optional(),
  message: z.string().max(4096).optional(), // scrubbed + cut to 500 server-side
});
const step = z.object({ name: slug(64), ok: z.boolean(), ms, rows: count.optional(), code: slug(64).optional() });
const outcome = z.enum(['processed', 'failed', 'skipped_duplicate']);
const signature = z.enum(['valid', 'invalid', 'not_checked']);

export const startRecord = z.object({
  kind: z.literal('start'), ...base,
  started_at: z.iso.datetime({ offset: true }).optional(),
  sdk: sdk.optional(),
  release: z.string().regex(/^[A-Za-z0-9._\-+/@:]{1,64}$/).optional(),
  deploy_env: z.enum(DEPLOY_ENVS).optional(),
  synthetic: z.boolean().optional(),
});
export const verifiedRecord = z.object({
  kind: z.literal('verified'), ...base,
  event_id: id, event_type: slug(100), livemode: z.boolean().nullable().optional(),
  object_type: slug(64).optional(), object_id: id.optional(), // ≤100: Checkout Session ids reach 66 (Stripe docs)
  // The provider's own creation time (unix seconds) and API version: display only, never used for ordering (I13).
  provider_created: z.number().int().min(0).max(4_102_444_800).optional(),
  api_version: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/).optional(),
});
export const rejectRecord = z.object({ kind: z.literal('reject'), ...base, reason: slug(40) });
export const finishRecord = z.object({
  kind: z.literal('finish'), ...base,
  outcome, signature: signature.optional(),
  http_status_returned: httpStatus.optional(), duration_ms: ms.optional(),
  error: error.optional(), steps: z.array(step).max(INGEST_LIMITS.maxSteps).optional(),
});
export const callRecord = z.object({
  kind: z.literal('call'), ...base,
  seq: z.number().int().min(0).max(INGEST_LIMITS.maxCalls - 1),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
  host: z.string().regex(/^[a-z0-9.-]{1,253}$/), // host only, never path/query
  status: httpStatus.optional(), ms, timeout_set: z.boolean(),
  outcome: z.enum(['ok', 'http_error', 'timeout', 'network', 'aborted']),
  content_class: z.enum(['json', 'text', 'html', 'binary', 'other']).optional(),
  size: count.optional(), label: slug(64).optional(),
});
export const sdkHealthRecord = z.object({
  kind: z.literal('sdk_health'), sdk_instance: uuid,
  dropped: count, retried: count, last_error_code: slug(64).optional(),
});

// P2.5: which of the environment variables the function needs were not set when it started. NAMES only (I3): a name that is
// not in `checked` cannot be "missing", so the server never accepts a claim about a name the report did not list.
const configName = z.string().regex(CONFIG_NAME_RE);
// P3.4 adds the deployment kind and addresses: LABEL + host name + scheme only, never a path, query or credentials.
const configUrl = z.object({
  label: z.string().regex(/^[A-Za-z0-9_]{1,64}$/), host: z.string().regex(/^[a-z0-9.:-]{1,253}$/), scheme: z.enum(URL_SCHEMES),
});
export const configRecord = z.object({
  kind: z.literal('config'), sdk_instance: uuid,
  checked: z.array(configName).max(CONFIG_LIMITS.maxNamesPerReport),
  missing: z.array(configName).max(CONFIG_LIMITS.maxNamesPerReport),
  deploy_env: z.enum(DEPLOY_ENVS).optional(),
  urls: z.array(configUrl).max(CONFIG_LIMITS.maxUrlsPerReport).optional(),
}).refine((r) => r.missing.every((n) => r.checked.includes(n))).refine((r) => r.checked.length > 0 || (r.urls?.length ?? 0) > 0);

export const ingestRecord = z.discriminatedUnion('kind', [startRecord, verifiedRecord, rejectRecord, finishRecord, callRecord, sdkHealthRecord, configRecord, requestRecord, expectRecord]);
export type IngestRecord = z.infer<typeof ingestRecord>;
export type StartRecord = z.infer<typeof startRecord>;
export type VerifiedRecord = z.infer<typeof verifiedRecord>;
export type RejectRecord = z.infer<typeof rejectRecord>;
export type FinishRecord = z.infer<typeof finishRecord>;
export type CallRecord = z.infer<typeof callRecord>;
export type SdkHealthRecord = z.infer<typeof sdkHealthRecord>;
export type ConfigRecord = z.infer<typeof configRecord>;

/** Envelope only; records are validated one by one so a bad record does not sink the batch. */
export const ingestEnvelope = z.object({ records: z.array(z.unknown()).min(1).max(INGEST_LIMITS.maxBatch) });

/** How many keys of `raw` were dropped by parsing into `parsed` (recursive). Feeds the "stripped fields" metric. */
export function countStripped(raw: unknown, parsed: unknown): number {
  if (Array.isArray(raw) && Array.isArray(parsed)) return raw.reduce<number>((n, item, i) => n + countStripped(item, parsed[i]), 0);
  if (isObj(raw) && isObj(parsed)) {
    let n = 0;
    for (const [k, v] of Object.entries(raw)) n += k in parsed ? countStripped(v, parsed[k]) : 1;
    return n;
  }
  return 0;
}
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
