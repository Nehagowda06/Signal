// Error codes defined once. Client sees code + safeMessage only (no stack/SQL/host/path).
const DEFS = {
  invalid_request: { httpStatus: 400, safeMessage: 'Invalid request' },
  unauthenticated: { httpStatus: 401, safeMessage: 'Authentication required' },
  invalid_records: { httpStatus: 422, safeMessage: 'No valid records' },
  not_found: { httpStatus: 404, safeMessage: 'Not found' },
  payload_too_large: { httpStatus: 413, safeMessage: 'Payload too large' },
  limit_reached: { httpStatus: 409, safeMessage: 'Limit reached' },
  quota_exceeded: { httpStatus: 429, safeMessage: 'Quota exceeded' },
  rate_limited: { httpStatus: 429, safeMessage: 'Too many requests' },
  internal_error: { httpStatus: 500, safeMessage: 'Internal error' },
  invalid_config: { httpStatus: 500, safeMessage: 'Invalid configuration' },
  unsafe_database: { httpStatus: 500, safeMessage: 'Unsafe database target' },
  not_ready: { httpStatus: 503, safeMessage: 'Service not ready' },
  db_unavailable: { httpStatus: 503, safeMessage: 'Service temporarily unavailable' },
  auth_unavailable: { httpStatus: 503, safeMessage: 'Authentication temporarily unavailable' },
  overloaded: { httpStatus: 503, safeMessage: 'Service overloaded' },
} as const;

export type ErrorCode = keyof typeof DEFS;
export const ERROR_CODES = Object.keys(DEFS) as ErrorCode[];

interface ErrorOptionsEx {
  cause?: unknown;
  message?: string;
  retryAfterSeconds?: number;
}

export class AppError extends Error {
  readonly httpStatus: number;
  readonly safeMessage: string;
  /** Set on 429: seconds until the client may retry. */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    readonly code: ErrorCode,
    readonly retryable: boolean,
    options?: ErrorOptionsEx,
  ) {
    super(options?.message ?? DEFS[code].safeMessage, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.httpStatus = DEFS[code].httpStatus;
    this.safeMessage = DEFS[code].safeMessage;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

/** Retry may succeed: network, 5xx, 429, timeout, PG 40001/40P01. */
export class TransientError extends AppError {
  constructor(code: ErrorCode, options?: ErrorOptionsEx) {
    super(code, true, options);
  }
}

/** Retry cannot succeed: 4xx, validation, auth, constraint. */
export class PermanentError extends AppError {
  constructor(code: ErrorCode, options?: ErrorOptionsEx) {
    super(code, false, options);
  }
}
