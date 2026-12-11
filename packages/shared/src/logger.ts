import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };

// I3: never log secrets/body. Paths cover top-level and one nesting level.
export const REDACT_PATHS = [
  'authorization', 'cookie', 'password', 'token', 'secret', 'body',
  '*.authorization', '*.cookie', '*.password', '*.token', '*.secret', '*.body',
  'req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
];

const MAX_ERR_MESSAGE = 300;

// Path only: query strings can carry tokens.
function reqSerializer(req: { method?: string; url?: string; id?: unknown }): Record<string, unknown> {
  return { method: req.method, path: req.url?.split('?')[0], id: req.id };
}

function errSerializer(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { type: typeof err };
  const code = (err as { code?: unknown }).code;
  return { type: err.name, code: typeof code === 'string' ? code : undefined, message: err.message.slice(0, MAX_ERR_MESSAGE), stack: err.stack };
}

export function createLogger(opts: { level: string; name: string; destination?: DestinationStream }): Logger {
  const options = {
    level: opts.level,
    base: { service: opts.name },
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    serializers: { req: reqSerializer, err: errSerializer },
  };
  return opts.destination ? pino(options, opts.destination) : pino(options);
}
