import { shapeByType, shapeOfJson, shapeOfResponse, type Shape } from './shape';
import type { FastifyLike, FastifyRequestLike, NodeRequestLike, NodeResponseLike, RouteOptions, RouteAdapterOptions } from './types';
import { clampMs, errorInfo, slug } from './util';

// P3.1 / P3.2 / P4.1: one request core, wrapped for fetch-style handlers (Next App Router, Edge, Hono), Express, Fastify and
// plain Node handlers. Same fail-open rules as webhooks: never throws into the host, never reads a request body, never changes
// what the host returns or throws.

export interface RouteDeps {
  enqueue: (record: object) => void;
  kick: () => void;
  deliver: () => Promise<void>;
  instance: string;
  deployEnv: string | undefined;
  release: string | undefined;
  now: () => number;
  uuid: () => string;
  earlyStartMs: number;
  closed: () => boolean;
  guard: <T>(fn: () => T, fallback: T) => T;
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const UNMATCHED = 'unmatched';

/** A declared template in the characters the server accepts. Ids inside a path are folded server-side. */
export const routeName = (name: unknown): string => {
  const s = typeof name === 'string' ? (name.split(/[?#]/)[0] ?? '').replace(/[^A-Za-z0-9_\-./:[\]{}*()]/g, '_').slice(0, 100) : '';
  return s === '' ? UNMATCHED : s;
};

interface Tracked {
  end: (status: number, extra?: { errorCode?: string | undefined; shape?: Shape | undefined }) => Promise<void>;
}

/** One request. `name` is read when a record is written: a framework knows the route only after matching it. */
function track(d: RouteDeps, method: string, name: () => string, maxSeconds: number | undefined): Tracked | undefined {
  if (d.closed() || !METHODS.has(method)) return undefined; // preflights and HEAD probes are not requests worth counting
  const maxMs = typeof maxSeconds === 'number' && maxSeconds > 0 ? clampMs(maxSeconds * 1000) : undefined;
  const id = d.uuid();
  const startedAt = d.now();
  const base = (phase: 'start' | 'end'): Record<string, unknown> => ({
    kind: 'request', sdk_instance: d.instance, request_id: id, phase, route: routeName(name()), method,
    ...(maxMs === undefined ? {} : { max_ms: maxMs }),
    ...(d.deployEnv === undefined ? {} : { deploy_env: d.deployEnv }),
    ...(d.release === undefined ? {} : { release: d.release }),
  });
  let done = false;
  // A request still running after a moment announces itself: if the platform kills it, the start is all that arrives.
  const timer = setTimeout(() => {
    d.guard(() => { d.enqueue(base('start')); d.kick(); }, undefined);
  }, d.earlyStartMs);
  (timer as unknown as { unref?: () => void }).unref?.();
  return {
    async end(status, extra) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      d.enqueue({
        ...base('end'), status, ms: clampMs(d.now() - startedAt),
        ...(extra?.errorCode === undefined ? {} : { error_code: extra.errorCode }),
        ...(extra?.shape === undefined ? {} : { shape: extra.shape }),
      });
      await d.deliver();
    },
  };
}

/** Next.js throws to redirect or answer "not found": those are answers, not failures. */
function thrownStatus(err: unknown): number {
  const digest = (err as { digest?: unknown } | null | undefined)?.digest;
  if (typeof digest !== 'string') return 500;
  if (digest.startsWith('NEXT_REDIRECT')) return 307;
  if (digest === 'NEXT_NOT_FOUND') return 404;
  const m = /^NEXT_HTTP_ERROR_FALLBACK;(\d{3})/.exec(digest);
  return m ? Number(m[1]) : 500;
}

export function fetchRoute<A extends unknown[], R>(d: RouteDeps, options: RouteOptions, handler: (request: Request, ...rest: A) => R | Promise<R>): (request: Request, ...rest: A) => Promise<R> {
  const name = d.guard(() => routeName(options.name), UNMATCHED);
  return async (request, ...rest) => {
    const run = d.guard(() => track(d, request.method.toUpperCase(), () => name, options.maxDurationSeconds), undefined);
    const report = async (fn: () => Promise<void>): Promise<void> => {
      try { await fn(); } catch { /* telemetry only */ }
    };
    let result: R;
    try {
      result = await handler(request, ...rest);
    } catch (err) {
      if (run) await report(() => run.end(thrownStatus(err), { errorCode: d.guard(() => slug(errorInfo(err).code ?? errorInfo(err).class, 64), undefined) }));
      throw err; // ORIGINAL error
    }
    if (run) {
      await report(async () => {
        const status = (result as { status?: unknown } | null | undefined)?.status;
        const shape = options.shape === true && result instanceof Response ? await shapeOfResponse(result) : undefined;
        await run.end(typeof status === 'number' && status >= 100 && status <= 599 ? status : 200, { shape });
      });
    }
    return result; // the same object, body untouched
  };
}

/** Sees what is passed to `res.json(body)` (Express, Next Pages) and passes the call on unchanged. */
function captureJson(d: RouteDeps, res: NodeResponseLike, seen: (shape: Shape | undefined) => void): void {
  if (typeof res.json !== 'function') return;
  const original = res.json as (this: unknown, ...args: unknown[]) => unknown;
  res.json = function json(this: unknown, ...args: unknown[]) {
    seen(d.guard(() => shapeOfJson(args[0]), undefined));
    return original.apply(this, args);
  };
}

/** Records a Node-style response when it ends. `close` without `finish` = the caller went away (499), never a failure of yours. */
function watch(d: RouteDeps, req: NodeRequestLike, res: NodeResponseLike, name: () => string, options: RouteAdapterOptions, captured: () => Shape | undefined): void {
  const run = track(d, (req.method ?? 'GET').toUpperCase(), name, options.maxDurationSeconds);
  if (run === undefined) return;
  const done = (finished: boolean): void => {
    d.guard(() => {
      const status = finished && typeof res.statusCode === 'number' ? res.statusCode : 499;
      let shape: Shape | undefined;
      if (options.shape === true && finished) {
        const type = res.getHeader?.('content-type');
        shape = captured() ?? shapeByType(typeof type === 'string' ? type : undefined, status);
      }
      run.end(status, { shape }).catch(() => undefined);
    }, undefined);
  };
  res.once('finish', () => { done(true); });
  res.once('close', () => { done(false); });
}

/** Express (and anything with the same `(req, res, next)` shape): `app.use(monitor.express())` BEFORE your routes. */
export function expressMiddleware(d: RouteDeps, options: RouteAdapterOptions): (req: NodeRequestLike, res: NodeResponseLike, next: (err?: unknown) => void) => void {
  return (req, res, next) => {
    d.guard(() => {
      let shape: Shape | undefined;
      if (options.shape === true) captureJson(d, res, (s) => { shape = s; });
      // The matched TEMPLATE, never the raw URL. Read late: Express sets req.route while handling.
      watch(d, req, res, () => (typeof req.route?.path === 'string' ? `${req.baseUrl ?? ''}${req.route.path}` : UNMATCHED), options, () => shape);
    }, undefined);
    next();
  };
}

/** Plain Node handler, e.g. a Next.js Pages Router API route: `export default monitor.nodeRoute({ name: '/api/pay' }, handler)`. */
export function nodeRoute<Q extends NodeRequestLike, S extends NodeResponseLike, R>(d: RouteDeps, options: RouteOptions, handler: (req: Q, res: S) => R): (req: Q, res: S) => R {
  const name = d.guard(() => routeName(options.name), UNMATCHED);
  return (req, res) => {
    let shape: Shape | undefined;
    d.guard(() => {
      if (options.shape === true) captureJson(d, res, (s) => { shape = s; });
      watch(d, req, res, () => name, options, () => shape);
    }, undefined);
    return handler(req, res);
  };
}

/** Fastify plugin: `await app.register(monitor.fastify())`. Applies to the whole app (not encapsulated). */
export function fastifyPlugin(d: RouteDeps, options: RouteAdapterOptions): (app: FastifyLike, opts: unknown, done: () => void) => void {
  const runs = new WeakMap<object, { run: Tracked; shape?: Shape | undefined }>();
  const plugin = (app: FastifyLike, _opts: unknown, ready: () => void): void => {
    d.guard(() => {
      app.addHook('onRequest', (req: FastifyRequestLike, _reply: unknown, next: () => void) => {
        d.guard(() => {
          const run = track(d, (req.method ?? 'GET').toUpperCase(), () => req.routeOptions?.url ?? req.routerPath ?? UNMATCHED, options.maxDurationSeconds);
          if (run) runs.set(req, { run });
        }, undefined);
        next();
      });
      if (options.shape === true) {
        app.addHook('preSerialization', (req: FastifyRequestLike, _reply: unknown, payload: unknown, next: (err: null, payload: unknown) => void) => {
          d.guard(() => {
            const state = runs.get(req);
            if (state) state.shape = shapeOfJson(payload);
          }, undefined);
          next(null, payload);
        });
      }
      const end = (req: object, status: number, type: unknown): void => {
        const state = runs.get(req);
        if (state === undefined) return;
        const shape = options.shape === true ? state.shape ?? shapeByType(typeof type === 'string' ? type : undefined, status) : undefined;
        state.run.end(status, { shape }).catch(() => undefined);
      };
      app.addHook('onResponse', (req: FastifyRequestLike, reply: NodeResponseLike, next: () => void) => {
        d.guard(() => { end(req, typeof reply.statusCode === 'number' ? reply.statusCode : 200, reply.getHeader?.('content-type')); }, undefined);
        next();
      });
      app.addHook('onRequestAbort', (req: FastifyRequestLike, next: () => void) => {
        d.guard(() => { end(req, 499, undefined); }, undefined);
        next();
      });
    }, undefined);
    ready();
  };
  (plugin as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
  return plugin;
}
