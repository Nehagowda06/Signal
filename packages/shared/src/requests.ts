import { z } from 'zod';
import { DEPLOY_ENVS } from './config-checks';

// P3.1 / P4.2 / P4.3 route telemetry. Counts only: a route is a DECLARED TEMPLATE, never a raw path, and response shapes carry
// key names and types, never a value.

export const ROUTE_LIMITS = {
  routesPerEnvironment: 100,
  requestsPerDay: 100_000,
  nameMax: 100,
  shapeMax: 1024,
  bucketMs: 300_000,
  /** Judged window and the history it is compared with. */
  windowMs: 900_000,
  baselineMs: 86_400_000,
  /** 5xx: at least this many in the window AND this share of the requests. */
  errorMin: 3,
  errorRatio: 0.2,
  /** A request is "close to the time limit" at this share of the declared maximum. */
  nearTimeoutRatio: 0.8,
  slowMin: 2,
  /** 401/403: count and share in the window; `authFactor` × the usual share, or `authAloneRatio` when there is no history. */
  authMin: 5,
  authRatio: 0.5,
  authFactor: 3,
  authBaselineMin: 20,
  authAloneMin: 10,
  authAloneRatio: 0.8,
  /** Response shapes: each family seen at least this often, within this time. */
  shapeMin: 3,
  shapeWindowMs: 3_600_000,
  /** A started request with no declared maximum is judged never-finished after this, plus the grace. */
  defaultDeadlineMs: 60_000,
  graceMs: 30_000,
} as const;

export const ROUTE_OVERFLOW = '__other';
export const ROUTE_NAME_RE = /^[A-Za-z0-9_\-./:[\]{}*()]{1,100}$/;
export const SHAPE_FAMILIES = ['error_key', 'message_key', 'json_other', 'html', 'empty', 'non_json'] as const;
export type ShapeFamily = (typeof SHAPE_FAMILIES)[number];
/** Key paths and types only, e.g. `data.id:string,data.items[].name:string`. */
export const SHAPE_RE = /^[A-Za-z0-9_*.[\]:,]{0,1024}$/;

// Path segments that are ids, not route names: numbers, UUIDs, long mixed tokens. Defence for a caller that passes a real path.
const ID_SEGMENT = /^(?:\d+|[0-9a-fA-F]{8}-[0-9a-fA-F-]{27}|(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,})$/;
export const routeTemplate = (name: string): string => name.split('/').map((s) => (ID_SEGMENT.test(s) ? ':id' : s)).join('/');

/** Upper bounds (ms) of the latency histogram; the last bucket is everything above. */
export const LATENCY_BOUNDS = [100, 250, 500, 1000, 2500, 5000, 10_000, 30_000] as const;
export const HIST_SIZE = LATENCY_BOUNDS.length + 1;
export const latencyBucket = (ms: number): number => {
  const i = LATENCY_BOUNDS.findIndex((b) => ms <= b);
  return i === -1 ? LATENCY_BOUNDS.length : i;
};

/** The bound below which `q` of the requests finished (an upper bound, not an exact percentile). null = nothing measured. */
export function percentileBound(hist: readonly number[], q = 0.95): { ms: number; over: boolean } | null {
  const total = hist.reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  let seen = 0;
  for (let i = 0; i < hist.length; i++) {
    seen += hist[i] ?? 0;
    if (seen >= Math.ceil(total * q)) {
      const bound = LATENCY_BOUNDS[i];
      return bound === undefined ? { ms: LATENCY_BOUNDS[LATENCY_BOUNDS.length - 1] ?? 0, over: true } : { ms: bound, over: false };
    }
  }
  return null;
}

const ms = z.number().int().min(0).max(3_600_000);
export const requestRecord = z.object({
  kind: z.literal('request'),
  sdk_instance: z.uuid(),
  request_id: z.uuid(),
  /** `start` is sent only for a request still running after a moment: it is how a killed function is noticed. */
  phase: z.enum(['start', 'end']),
  route: z.string().regex(ROUTE_NAME_RE),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
  status: z.number().int().min(100).max(599).optional(),
  ms: ms.optional(),
  max_ms: ms.optional(),
  error_code: z.string().regex(/^[a-z0-9_.:-]{1,64}$/).optional(),
  deploy_env: z.enum(DEPLOY_ENVS).optional(),
  release: z.string().regex(/^[A-Za-z0-9._\-+/@:]{1,64}$/).optional(),
  shape: z.object({ family: z.enum(SHAPE_FAMILIES), keys: z.string().regex(SHAPE_RE) }).optional(),
}).refine((r) => r.phase === 'start' || r.status !== undefined);
export type RequestRecord = z.infer<typeof requestRecord>;

// P4.4: did an outside API answer the way the app expects? The app judges; only the verdict and KEY PATHS travel, never a value.
export const EXPECT_LIMITS = { labelsPerEnvironment: 100, paths: 10, pathMax: 100, mismatchesToOpen: 2 } as const;
export const EXPECT_REASONS = ['status', 'content_type', 'shape', 'network'] as const;
const keyPath = z.string().regex(/^[A-Za-z0-9_*.[\]]{1,100}$/);
export const expectRecord = z.object({
  kind: z.literal('expect'),
  sdk_instance: z.uuid(),
  check_id: z.uuid(),
  label: z.string().regex(/^[a-z0-9_.:-]{1,64}$/),
  host: z.string().regex(/^[a-z0-9.-]{1,253}$/),
  result: z.enum(['match', 'mismatch']),
  status: z.number().int().min(100).max(599).optional(),
  content_class: z.enum(['json', 'text', 'html', 'binary', 'other']).optional(),
  reasons: z.array(z.enum(EXPECT_REASONS)).max(4),
  missing: z.array(keyPath).max(EXPECT_LIMITS.paths),
  extra: z.array(keyPath).max(EXPECT_LIMITS.paths),
});
export type ExpectRecord = z.infer<typeof expectRecord>;
