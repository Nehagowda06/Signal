import { rejectReasonFor } from '@signal/shared/sig-patterns';
import { judge } from './expect';
import { expressMiddleware, fastifyPlugin, fetchRoute, nodeRoute, type RouteDeps } from './routes';
import { Transport } from './transport';
import type {
  DbOptions, ConfigSpec, EnvGetter, EventMeta, FetchOptions, FlushResult, Internals, Monitor, MonitorOptions, MonitorStats, PingResult, TestEventResult, VerifyOptions,
  WebhookContext, WebhookOptions, ProviderAdapter,
} from './types';
import {
  ENV_NAMES_MAX, ENV_NAME_RE, ENV_PREFIX, URL_LABELS_MAX, urlReport, KEY_RE, LIMITS, PROVIDER_RE, VERSION, clampMs, contentClass, detectRuntime, errorInfo, g, hostOf, isBrowser, isThenable, judgeDbResult, safeId, safeSeconds, safeType, slug,
} from './util';

const DEPLOY_ENVS = new Set(['production', 'preview', 'development', 'unknown']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const WARN_INTERVAL_MS = 60_000;
const TEST_PROVIDER = 'custom:signal-test';

const defaultInternals = (): Internals => ({
  fetch: (...a) => globalThis.fetch(...a), // resolved per call: host polyfills/instrumentation keep working
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  wall: () => Date.now(),
  random: () => Math.random(),
  uuid: () => crypto.randomUUID(),
  backoffBaseMs: 200,
  backoffCapMs: 10_000,
  maxRetryAfterMs: 30_000,
});

type Handler<A extends unknown[], R> = (ctx: WebhookContext, ...args: A) => R | Promise<R>;

/**
 * Fail-open core. Rules (I8): never throw into the host, never block past the budget, rethrow the handler's ORIGINAL
 * error, never read request bodies, never touch Node globals. Every SDK-owned code path is wrapped in `guard`.
 */
export function createMonitor(options: MonitorOptions = {}): Monitor {
  try {
    return build(options);
  } catch (err) {
    warnRaw(options.onWarn, `disabled: ${errMsg(err)}`);
    return disabledMonitor(options.getEnv);
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.name : 'error';
}
function warnRaw(sink: ((m: string) => void) | undefined, message: string): void {
  try {
    const line = `[signal-sdk] ${message}`;
    if (sink) sink(line);
    else g.console?.warn?.(line);
  } catch {
    // a throwing warn sink must never reach the host
  }
}

const NOOP_CTX: WebhookContext = {
  verify: (fn) => fn(),
  step: async (_name, fn) => fn(),
  db: (_name, result) => result,
  skippedDuplicate: () => undefined,
  meta: () => undefined,
  fetch: (_label, input, init) => globalThis.fetch(input, init),
};

/**
 * Deno.serve hands a handler the Request only when the function declares a parameter. A bare `(...args)` wrapper
 * declares none, so every delivery would arrive without its request: declare the handler's own, and at least one.
 */
function declaring<F extends (...args: never[]) => unknown>(wrapper: F, handler: { length: number }): F {
  return Object.defineProperty(wrapper, 'length', { value: Math.max(handler.length - 1, 1), configurable: true });
}

function passthrough<A extends unknown[], R>(handler: Handler<A, R>): (...args: A) => Promise<R> {
  return declaring(async (...args: A) => handler(NOOP_CTX, ...args), handler);
}

/** Reads each valid, distinct name once. The value is only tested for "has content" and dropped: it never reaches a record, a log or a return value. */
function checkEnv(names: readonly string[], read: EnvGetter | undefined, warn: (cls: string, message: string) => void): { checked: string[]; missing: string[] } {
  const checked: string[] = [];
  const missing: string[] = [];
  if (read === undefined) {
    warn('config', 'requireEnv(): no getter given and no getEnv option; nothing was checked');
    return { checked, missing };
  }
  const seen = new Set<string>();
  let invalid = 0;
  for (const name of Array.isArray(names) ? names : []) {
    if (typeof name !== 'string' || !ENV_NAME_RE.test(name)) { invalid++; continue; }
    if (seen.has(name)) continue;
    if (seen.size >= ENV_NAMES_MAX) { invalid++; continue; }
    seen.add(name);
    let value: unknown;
    try {
      value = read(name);
    } catch {
      warn('config', 'requireEnv(): the getter threw for a name; that name was not judged');
      continue;
    }
    checked.push(name);
    if (typeof value !== 'string' || value === '') missing.push(name);
  }
  if (invalid > 0) warn('config', `requireEnv(): ${invalid} name(s) ignored (letters, digits and _ only, at most ${ENV_NAMES_MAX} names)`);
  return { checked, missing };
}

const EMPTY_STATS: MonitorStats = { enabled: false, buffered: 0, sent: 0, dropped: 0, retried: 0, rejected: 0, lastErrorCode: undefined };
function disabledMonitor(getEnv?: EnvGetter): Monitor {
  return {
    enabled: false,
    webhook: (_o, handler) => passthrough(handler),
    edge: (_o, handler) => async (request, ...rest) => handler(request, NOOP_CTX, ...rest),
    route: (_o, handler) => async (request, ...rest) => handler(request, ...rest),
    fetch: (_label, input, init) => globalThis.fetch(input, init),
    nodeRoute: (_o, handler) => (req, res) => handler(req, res),
    express: () => (_req, _res, next) => { next(); },
    fastify: () => Object.assign((_app: unknown, _opts: unknown, done: () => void) => { done(); }, { [Symbol.for('skip-override')]: true }),
    // Not sending, but still answering locally: a missing variable is worth knowing about even when reporting is off.
    requireEnv: (names, getter) => Promise.resolve(checkEnv(names, getter ?? getEnv, (_c, message) => { warnRaw(undefined, message); }).missing),
    checkConfig: (spec, getter) => Promise.resolve(checkEnv((spec as ConfigSpec | undefined)?.env ?? [], getter ?? getEnv, (_c, message) => { warnRaw(undefined, message); }).missing),
    ping: () => Promise.resolve({ ok: false, error: 'disabled' }),
    sendTestEvent: () => Promise.resolve({ ok: false, deliveryId: '' }),
    flush: () => Promise.resolve({ pending: 0, dropped: 0 }),
    close: () => Promise.resolve({ pending: 0, dropped: 0 }),
    stats: () => ({ ...EMPTY_STATS }),
  };
}

function build(options: MonitorOptions): Monitor {
  const warnTimes = new Map<string, number>();
  const internals: Internals = { ...defaultInternals(), ...options.internals };
  const now = (): number => internals.now();
  const warn = (cls: string, message: string): void => {
    try {
      const t = now();
      const last = warnTimes.get(cls);
      if (last !== undefined && t - last < WARN_INTERVAL_MS) return;
      if (warnTimes.size > 64) warnTimes.clear();
      warnTimes.set(cls, t);
      warnRaw(options.onWarn, message);
    } catch {
      // never reaches the host
    }
  };
  const fault = (err: unknown): void => {
    warn('internal', `internal error (${errMsg(err)}); telemetry degraded, host app unaffected`);
  };
  const guard = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (err) {
      fault(err);
      return fallback;
    }
  };

  if (isBrowser()) {
    warn('browser', 'disabled: a browser was detected. The API key is a server secret and must never ship to a browser.');
    return disabledMonitor(options.getEnv);
  }
  const env = (name: string): string | undefined => guard(() => options.getEnv?.(`${ENV_PREFIX}_${name}`), undefined);
  const apiKey = options.apiKey ?? env('API_KEY');
  const ingestUrl = options.ingestUrl ?? env('INGEST_URL');
  if (apiKey === undefined || !KEY_RE.test(apiKey)) {
    warn('config', 'disabled: missing or malformed API key (expected sig_<test|live>_…)');
    return disabledMonitor(options.getEnv);
  }
  const base = parseBase(ingestUrl);
  if (base === undefined) {
    warn('config', 'disabled: ingestUrl missing or not https (http allowed for localhost only)');
    return disabledMonitor(options.getEnv);
  }

  const instance = guard(() => internals.uuid(), '');
  const releaseRaw = options.release ?? env('RELEASE');
  const release = releaseRaw !== undefined && /^[A-Za-z0-9._\-+/@:]{1,64}$/.test(releaseRaw) ? releaseRaw : undefined;
  // Vercel says which deployment this is in VERCEL_ENV (production | preview | development).
  const deployRaw = options.deployEnv ?? env('DEPLOY_ENV') ?? guard(() => options.getEnv?.('VERCEL_ENV'), undefined);
  const deployEnv = deployRaw !== undefined && DEPLOY_ENVS.has(deployRaw) ? deployRaw : undefined;
  const runtime = detectRuntime();
  const requestMs = pos(options.timeouts?.requestMs, 3000, 100, 30_000);
  const flushMs = pos(options.timeouts?.flushMs, 2000, 0, 30_000);
  const earlyStartMs = pos(options.timeouts?.earlyStartMs, 250, 0, 10_000);

  const transport = new Transport({
    endpoint: `${base}/v1/ingest`,
    apiKey,
    instance,
    fetch: () => internals.fetch,
    now,
    wall: internals.wall,
    random: internals.random,
    requestMs,
    flushMs,
    maxRecords: pos(options.limits?.maxBufferRecords, 500, 1, 10_000),
    maxBytes: pos(options.limits?.maxBufferBytes, 262_144, 1024, 8_388_608),
    maxInFlight: pos(options.limits?.maxInFlight, 2, 1, 8),
    maxAttempts: pos(options.limits?.maxAttempts, 4, 1, 10),
    backoffBaseMs: internals.backoffBaseMs,
    backoffCapMs: internals.backoffCapMs,
    maxRetryAfterMs: internals.maxRetryAfterMs,
    warn,
    fault,
  });

  const waitUntil = guard(() => options.waitUntil ?? detectWaitUntil(), undefined);
  const mode = options.delivery ?? (waitUntil ? 'waitUntil' : 'await');
  let closed = false;

  if (options.captureUnhandled === true) {
    guard(() => {
      // Opt-in: adding a listener changes host crash semantics (Deno/browser-style event only; Node uses process.on).
      g.addEventListener?.('unhandledrejection', () => {
        transport.stats.lastErrorCode = 'unhandled_rejection';
      });
    }, undefined);
  }

  const sdkInfo = { version: VERSION, runtime, instance };

  function deliver(): Promise<void> {
    // Called after a run finished: hand telemetry to the runtime according to the delivery mode.
    if (mode === 'background') {
      void transport.flush(0);
      return Promise.resolve();
    }
    const p = transport.flush(flushMs);
    if (mode === 'waitUntil' && waitUntil) {
      guard(() => {
        waitUntil(p);
      }, undefined);
      return Promise.resolve();
    }
    return p;
  }

  function webhook<A extends unknown[], R>(opts: WebhookOptions, handler: Handler<A, R>): (...args: A) => Promise<R> {
    const wanted = guard(() => opts.adapter?.id ?? opts.provider, undefined) as string | undefined;
    const provider = wanted !== undefined && PROVIDER_RE.test(wanted) ? wanted : undefined;
    if (provider === undefined) warn('config', 'webhook(): invalid provider (stripe|resend|github|custom:<slug>); this handler is not monitored');
    return declaring(async (...args: A): Promise<R> => {
      // Providers deliver with POST. A GET/HEAD/OPTIONS (uptime check, Signal's own address check, CORS preflight) is not a
      // delivery: recording it would report a bad signature the customer does not have. The handler still runs.
      const method = guard(() => (args[0] as { method?: unknown } | undefined)?.method, undefined);
      const delivery = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
      const run = provider !== undefined && !closed && delivery ? guard(() => beginRun(provider, opts.adapter), undefined) : undefined;
      let result: R;
      try {
        result = await handler(run ? run.ctx : NOOP_CTX, ...args);
      } catch (err) {
        if (run) await guardAsync(() => run.finish({ threw: true, err }));
        throw err; // ORIGINAL error, same identity
      }
      if (run) await guardAsync(() => run.finish({ threw: false, result }));
      return result;
    }, handler);
  }

  function edge<A extends unknown[], R>(opts: WebhookOptions, handler: (request: Request, ctx: WebhookContext, ...rest: A) => R | Promise<R>): (request: Request, ...rest: A) => Promise<R> {
    const wrapped = webhook(opts, (ctx: WebhookContext, request: Request, ...rest: A) => handler(request, ctx, ...rest));
    return (request, ...rest) => wrapped(request, ...rest);
  }

  async function checkConfig(spec: ConfigSpec, getter?: EnvGetter): Promise<string[]> {
    try {
      const names = (spec as ConfigSpec | undefined)?.env ?? [];
      const { checked, missing } = names.length > 0 ? checkEnv(names, getter ?? options.getEnv, warn) : { checked: [], missing: [] };
      const given = Object.entries((spec as ConfigSpec | undefined)?.urls ?? {}).filter(([, value]) => value !== undefined && value !== '');
      const urls = given.map(([label, value]) => urlReport(label, value)).filter((u) => u !== undefined).slice(0, URL_LABELS_MAX);
      if (urls.length < given.length) warn('config', `checkConfig(): ${given.length - urls.length} address(es) ignored (not an address, a label other than letters, digits and _, or over ${URL_LABELS_MAX})`);
      if ((checked.length > 0 || urls.length > 0) && !closed) {
        transport.enqueue({
          kind: 'config', sdk_instance: instance, checked, missing,
          ...(deployEnv === undefined ? {} : { deploy_env: deployEnv }), ...(urls.length === 0 ? {} : { urls }),
        });
        await deliver();
      }
      return missing;
    } catch (err) {
      fault(err);
      return [];
    }
  }

  const requireEnv = (names: readonly string[], getter?: EnvGetter): Promise<string[]> => checkConfig({ env: Array.isArray(names) ? names : [] }, getter);

  async function guardAsync(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      fault(err);
    }
  }

  function beginRun(provider: string, adapter?: ProviderAdapter): { ctx: WebhookContext; finish: (o: { threw: boolean; err?: unknown; result?: unknown }) => Promise<void> } {
    const deliveryId = internals.uuid();
    const startedAt = now();
    const steps: { name: string; ok: boolean; ms: number; rows?: number; code?: string }[] = [];
    const recordStep = (name: string, elapsed: number, ok: boolean, rows: number | undefined, code: string | undefined): void => {
      guard(() => {
        if (steps.length >= LIMITS.maxSteps) {
          transport.stats.dropped++;
          return;
        }
        const s: { name: string; ok: boolean; ms: number; rows?: number; code?: string } = { name: slug(name, 64), ok, ms: clampMs(elapsed) };
        if (rows !== undefined) s.rows = rows;
        if (code !== undefined) s.code = code;
        steps.push(s);
      }, undefined);
    };
    let calls = 0;
    let signature: 'valid' | 'invalid' | undefined;
    let skipped = false;
    let sentIdentity: EventMeta | undefined;
    let pendingMeta: EventMeta | undefined;
    let metaWarned = false;
    const base = { delivery_id: deliveryId, provider };

    const start: Record<string, unknown> = { kind: 'start', ...base, started_at: new Date(internals.wall()).toISOString(), sdk: sdkInfo };
    if (release !== undefined) start.release = release;
    if (deployEnv !== undefined) start.deploy_env = deployEnv;
    transport.enqueue(start);
    // Two-phase (I7): normally start+finish travel in ONE request; a handler that outlives earlyStartMs announces itself.
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    if (earlyStartMs === 0) transport.kick();
    else {
      startTimer = setTimeout(() => {
        transport.kick();
      }, earlyStartMs);
      (startTimer as unknown as { unref?: () => void }).unref?.();
    }

    const emitIdentity = (meta: EventMeta): void => {
      const event_id = safeId(meta.event_id);
      const event_type = safeType(meta.event_type);
      if (event_id === undefined || event_type === undefined) return;
      const rec: Record<string, unknown> = { kind: 'verified', ...base, event_id, event_type };
      if (typeof meta.livemode === 'boolean' || meta.livemode === null) rec.livemode = meta.livemode;
      const ot = safeType(meta.object_type, 64);
      const oi = safeId(meta.object_id);
      if (ot !== undefined) rec.object_type = ot;
      if (oi !== undefined) rec.object_id = oi;
      const created = safeSeconds(meta.provider_created);
      const apiVersion = safeVersion(meta.api_version);
      if (created !== undefined) rec.provider_created = created;
      if (apiVersion !== undefined) rec.api_version = apiVersion;
      const sent: EventMeta = { event_id, event_type };
      if ('livemode' in rec) sent.livemode = rec.livemode as boolean | null;
      if (ot !== undefined) sent.object_type = ot;
      if (oi !== undefined) sent.object_id = oi;
      if (created !== undefined) sent.provider_created = created;
      if (apiVersion !== undefined) sent.api_version = apiVersion;
      sentIdentity = sent;
      transport.enqueue(rec);
    };

    const onVerified = (verified: unknown, extract: ((v: never) => EventMeta | undefined) | undefined): void => {
      guard(() => {
        signature = 'valid';
        let meta: EventMeta | undefined;
        try {
          meta = extract ? (extract as (v: unknown) => EventMeta | undefined)(verified) : adapter ? adapter.extractMeta(verified) : stripeShape(verified);
        } catch (err) {
          fault(err); // user extractor threw: verification still counts as valid, identity unknown
        }
        const merged: EventMeta = { ...meta, ...fillOnly(meta, pendingMeta) };
        if (merged.synthetic === true) transport.enqueue({ kind: 'start', ...base, synthetic: true });
        if (merged.event_id !== undefined && merged.event_type !== undefined) emitIdentity(merged);
        else warn('identity', 'verify() succeeded but no event id/type could be read: pass { event } or call ctx.meta({ event_id, event_type })');
      }, undefined);
    };

    const onRejected = (err: unknown): void => {
      guard(() => {
        signature = 'invalid';
        const info = errorInfo(err);
        // A recognised cause travels as a fixed code; the error text itself is never sent for a rejected signature.
        const reason = rejectReasonFor({ error_class: info.class, error_code: info.code, error_message: info.message })
          ?? slug(info.code ?? info.class, 40, 'verification_failed');
        transport.enqueue({ kind: 'reject', ...base, reason });
      }, undefined);
    };

    const ctx: WebhookContext = {
      verify<T>(fn: () => T, vo?: VerifyOptions<Awaited<T>>): T {
        let out: T;
        try {
          out = fn(); // YOUR verifier. Its throw is rethrown untouched below.
        } catch (err) {
          onRejected(err);
          throw err;
        }
        const extract = vo?.event as ((v: never) => EventMeta | undefined) | undefined;
        if (isThenable(out)) {
          return Promise.resolve(out).then(
            (v) => {
              onVerified(v, extract);
              return v;
            },
            (err: unknown) => {
              onRejected(err);
              throw err;
            },
          ) as T;
        }
        onVerified(out, extract);
        return out;
      },

      async step<T>(name: string, fn: () => T | Promise<T>): Promise<T> {
        const t0 = guard(now, 0);
        const record = (ok: boolean, rows: number | undefined, code: string | undefined): void => {
          recordStep(name, guard(() => now() - t0, 0), ok, rows, code);
        };
        try {
          const v = await fn();
          record(true, Array.isArray(v) ? Math.min(v.length, 2_147_483_647) : undefined, undefined);
          return v;
        } catch (err) {
          record(false, undefined, guard(() => errorInfo(err).code, undefined));
          throw err;
        }
      },

      // Safe to repeat: only appends one step record. The result goes back untouched; nothing here can throw into the host.
      db<T>(stepName: string, result: T, options?: DbOptions): T {
        guard(() => {
          const asked = options?.expectRows;
          const valid = typeof asked === 'number' && Number.isInteger(asked) && asked >= 1 && asked <= 2_147_483_647;
          if (asked !== undefined && !valid) warn('db_option', 'ctx.db(): expectRows must be a whole number of at least 1; ignored');
          const j = judgeDbResult(result, valid ? asked : undefined);
          if (j === undefined) {
            warn('db_shape', 'ctx.db(): expected a Supabase result ({ data, error, count, status }); nothing recorded');
            return;
          }
          if (valid && j.rows === undefined && j.ok) warn('db_rows', 'ctx.db(): expectRows needs rows in the result: add .select() to the write or pass a count option; this call was not judged');
          recordStep(stepName, 0, j.ok, j.rows, j.code); // ms 0: the query ran before this call (wrap it in ctx.step to time it)
        }, undefined);
        return result;
      },

      skippedDuplicate(): void {
        skipped = true;
      },

      meta(m: EventMeta): void {
        guard(() => {
          if (m.synthetic === true) transport.enqueue({ kind: 'start', ...base, synthetic: true });
          if (signature === 'valid') {
            // Identity only ever attaches to a VERIFIED delivery (I5). First value wins; meta fills gaps.
            const merged = { ...sentIdentity, ...fillOnly(sentIdentity, m) };
            if (sentIdentity === undefined || changed(sentIdentity, merged)) emitIdentity(merged);
          } else {
            pendingMeta = { ...pendingMeta, ...m };
            if (signature === undefined && !metaWarned) {
              metaWarned = true;
              warn('meta', 'ctx.meta() is only used after a successful ctx.verify(); call verify first');
            }
          }
        }, undefined);
      },

      async fetch(label: string, input: string | URL | Request, init?: RequestInit, fo?: FetchOptions): Promise<Response> {
        const timeoutMs = fo?.timeoutMs !== undefined && fo.timeoutMs >= 1 && fo.timeoutMs <= 120_000 ? Math.floor(fo.timeoutMs) : undefined;
        const t0 = guard(now, 0);
        const state = { timedOut: false };
        let timer: ReturnType<typeof setTimeout> | undefined;
        let callInit = init;
        let cleanup: (() => void) | undefined;
        if (timeoutMs !== undefined) {
          // Opt-in only: combine our timeout with the caller's signal; otherwise the caller's init passes through untouched.
          const ctrl = new AbortController();
          const user = init?.signal;
          const onUser = (): void => {
            ctrl.abort(user?.reason);
          };
          if (user) {
            if (user.aborted) ctrl.abort(user.reason);
            else user.addEventListener('abort', onUser, { once: true });
          }
          timer = setTimeout(() => {
            state.timedOut = true;
            ctrl.abort();
          }, timeoutMs);
          cleanup = (): void => {
            clearTimeout(timer);
            user?.removeEventListener('abort', onUser);
          };
          callInit = { ...init, signal: ctrl.signal };
        }
        const report = (outcome: 'ok' | 'http_error' | 'timeout' | 'network' | 'aborted', res?: Response): void => {
          guard(() => {
            const seq = calls++;
            if (seq >= LIMITS.maxCalls) {
              transport.stats.dropped++;
              return;
            }
            const host = hostOf(input);
            if (host === undefined) return;
            const m = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
            const rec: Record<string, unknown> = {
              kind: 'call', ...base, seq, method: METHODS.has(m) ? m : 'GET', host, ms: clampMs(now() - t0),
              timeout_set: init?.signal !== undefined && init.signal !== null || timeoutMs !== undefined, outcome,
            };
            if (res) {
              rec.status = res.status;
              const cc = contentClass(res.headers.get('content-type'));
              if (cc !== undefined) rec.content_class = cc;
              const len = Number(res.headers.get('content-length'));
              if (Number.isInteger(len) && len >= 0 && len <= 2_147_483_647 && res.headers.get('content-length') !== null) rec.size = len;
            }
            if (label !== '') rec.label = slug(label, 64);
            transport.enqueue(rec);
          }, undefined);
        };
        try {
          const res = await internals.fetch(input, callInit);
          cleanup?.();
          report(res.status >= 400 ? 'http_error' : 'ok', res);
          await checkReply(label, input, res, fo);
          return res; // untouched: only a clone is read, and only when `expect` is given
        } catch (err) {
          cleanup?.();
          const name = guard(() => (err as { name?: unknown }).name, undefined);
          report(state.timedOut || name === 'TimeoutError' ? 'timeout' : name === 'AbortError' ? 'aborted' : 'network');
          if (name !== 'AbortError' || state.timedOut) await checkReply(label, input, undefined, fo);
          throw err;
        }
      },
    };

    async function finish(o: { threw: boolean; err?: unknown; result?: unknown }): Promise<void> {
      clearTimeout(startTimer);
      // A rejected signature stays "rejected" (terminal): no finish record, so forged requests never look like failed handlers.
      if (signature !== 'invalid') {
        const status = statusOf(o.result);
        const failedByStatus = !o.threw && status !== undefined && status >= 400;
        const outcome = o.threw || failedByStatus ? 'failed' : skipped ? 'skipped_duplicate' : 'processed';
        const rec: Record<string, unknown> = { kind: 'finish', ...base, outcome, duration_ms: clampMs(now() - startedAt) };
        if (signature === 'valid') rec.signature = 'valid';
        if (status !== undefined) rec.http_status_returned = status;
        if (o.threw) rec.error = errorInfo(o.err);
        else if (failedByStatus) rec.error = { code: `http_${status}` };
        if (steps.length > 0) rec.steps = steps;
        transport.enqueue(rec);
      }
      await deliver();
    }

    return { ctx, finish };
  }

  /** Enqueues the verdict on a reply. Never throws; does nothing without `expect`. */
  async function checkReply(label: string, input: string | URL | Request, res: Response | undefined, fo: FetchOptions | undefined): Promise<void> {
    const expected = fo?.expect;
    if (expected === undefined || closed) return;
    try {
      const host = hostOf(input);
      const verdict = await judge(res, expected);
      if (host === undefined || verdict === undefined) return;
      const type = res ? contentClass(res.headers.get('content-type')) : undefined;
      transport.enqueue({
        kind: 'expect', sdk_instance: instance, check_id: internals.uuid(), label: slug(label, 64), host, ...verdict,
        ...(res ? { status: res.status } : {}), ...(type === undefined ? {} : { content_class: type }),
      });
    } catch (err) {
      fault(err);
    }
  }

  /** fetch() outside a handler run: same timeout option and the same reply check. */
  async function checkedFetch(label: string, input: string | URL | Request, init?: RequestInit, fo?: FetchOptions): Promise<Response> {
    const ms = fo?.timeoutMs !== undefined && fo.timeoutMs >= 1 && fo.timeoutMs <= 120_000 ? Math.floor(fo.timeoutMs) : undefined;
    // Opt-in timeout, combined with the caller's signal (AbortSignal.any is not in every runtime).
    const ctrl = ms === undefined ? undefined : new AbortController();
    const theirs = init?.signal;
    const abort = (): void => { ctrl?.abort(theirs?.reason); };
    if (ctrl && theirs?.aborted) abort();
    else if (ctrl) theirs?.addEventListener('abort', abort, { once: true });
    const timer = ctrl ? setTimeout(() => { ctrl.abort(); }, ms) : undefined;
    const settled = (): void => { clearTimeout(timer); theirs?.removeEventListener('abort', abort); };
    let res: Response;
    try {
      res = await internals.fetch(input, ctrl ? { ...init, signal: ctrl.signal } : init);
      settled();
    } catch (err) {
      settled();
      if (theirs?.aborted !== true) { // the caller cancelling is not the API's fault
        await checkReply(label, input, undefined, fo);
        if (fo?.expect) await guardAsync(deliver);
      }
      throw err; // ORIGINAL error
    }
    await checkReply(label, input, res, fo);
    if (fo?.expect) await guardAsync(deliver);
    return res;
  }

  async function ping(): Promise<PingResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      ctrl.abort();
    }, requestMs);
    try {
      const res = await internals.fetch(`${base}/v1/ping`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: '{}',
        signal: ctrl.signal,
        redirect: 'error',
      });
      if (res.status === 401 || res.status === 403) return { ok: false, error: 'auth' };
      if (!res.ok) return { ok: false, error: `http_${res.status}` };
      const j = (await res.json().catch(() => undefined)) as { environment?: unknown } | undefined;
      const environment = j?.environment === 'test' || j?.environment === 'live' ? j.environment : undefined;
      return environment ? { ok: true, environment } : { ok: true };
    } catch {
      return { ok: false, error: ctrl.signal.aborted ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  async function sendTestEvent(): Promise<TestEventResult> {
    const deliveryId = guard(() => internals.uuid(), '');
    try {
      const before = { sent: transport.stats.sent, dropped: transport.stats.dropped };
      const base = { delivery_id: deliveryId, provider: TEST_PROVIDER };
      transport.enqueue({ kind: 'start', ...base, started_at: new Date(internals.wall()).toISOString(), sdk: sdkInfo, synthetic: true });
      transport.enqueue({ kind: 'finish', ...base, outcome: 'processed', http_status_returned: 200, duration_ms: 0 });
      await transport.flush(requestMs + flushMs);
      const ok = transport.pending === 0 && transport.stats.dropped === before.dropped && transport.stats.sent >= before.sent + 2;
      return { ok, deliveryId };
    } catch (err) {
      fault(err);
      return { ok: false, deliveryId };
    }
  }

  async function flush(): Promise<FlushResult> {
    await transport.flush(flushMs);
    return { pending: transport.pending, dropped: transport.stats.dropped };
  }

  const routes: RouteDeps = {
    enqueue: (record) => { transport.enqueue(record); },
    kick: () => { transport.kick(); },
    deliver, instance, deployEnv, release, now,
    uuid: () => internals.uuid(),
    earlyStartMs,
    closed: () => closed,
    guard,
  };

  return {
    enabled: true,
    webhook,
    edge,
    route: (o, handler) => fetchRoute(routes, o, handler),
    fetch: checkedFetch,
    nodeRoute: (o, handler) => nodeRoute(routes, o, handler),
    express: (o = {}) => expressMiddleware(routes, o),
    fastify: (o = {}) => fastifyPlugin(routes, o),
    requireEnv,
    checkConfig,
    ping,
    sendTestEvent,
    flush,
    async close() {
      closed = true;
      return flush();
    },
    stats: () => ({ enabled: true, buffered: transport.pending, ...transport.stats }),
  };
}

function parseBase(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    const u = new URL(url);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
    if (u.username !== '' || u.password !== '') return undefined;
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return undefined;
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return undefined;
  }
}

function pos(v: number | undefined, dflt: number, min: number, max: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.floor(v))) : dflt;
}

function detectWaitUntil(): ((p: Promise<unknown>) => void) | undefined {
  const e = g.EdgeRuntime;
  return typeof e === 'object' && typeof e.waitUntil === 'function' ? (p) => e.waitUntil?.(p) : undefined;
}

function statusOf(result: unknown): number | undefined {
  try {
    const s = (result as { status?: unknown } | null | undefined)?.status;
    return typeof s === 'number' && Number.isInteger(s) && s >= 100 && s <= 599 ? s : undefined;
  } catch {
    return undefined;
  }
}

const safeVersion = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(v) ? v : undefined);

/** Stripe-shaped event (id, type, livemode, created, api_version, data.object.{object,id}). Nothing else is read. Another shape → no identity (use `event` / ctx.meta). */
function stripeShape(v: unknown): EventMeta | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const e = v as { id?: unknown; type?: unknown; livemode?: unknown; created?: unknown; api_version?: unknown; data?: { object?: { object?: unknown; id?: unknown } } };
  const meta: EventMeta = {};
  const id = safeId(e.id);
  const type = safeType(e.type);
  if (id !== undefined) meta.event_id = id;
  if (type !== undefined) meta.event_type = type;
  if (typeof e.livemode === 'boolean') meta.livemode = e.livemode;
  const ot = safeType(e.data?.object?.object, 64);
  const oi = safeId(e.data?.object?.id);
  if (ot !== undefined) meta.object_type = ot;
  if (oi !== undefined) meta.object_id = oi;
  const created = safeSeconds(e.created);
  const apiVersion = safeVersion(e.api_version);
  if (created !== undefined) meta.provider_created = created;
  if (apiVersion !== undefined) meta.api_version = apiVersion;
  return meta;
}

/** Fields of `extra` the `have` object does not already carry (first value wins). */
function fillOnly(have: EventMeta | undefined, extra: EventMeta | undefined): EventMeta {
  const out: EventMeta = {};
  if (!extra) return out;
  for (const k of ['event_id', 'event_type', 'livemode', 'object_type', 'object_id', 'provider_created', 'api_version', 'synthetic'] as const) {
    if (extra[k] !== undefined && have?.[k] === undefined) (out as Record<string, unknown>)[k] = extra[k];
  }
  return out;
}

function changed(a: EventMeta, b: EventMeta): boolean {
  return (['event_id', 'event_type', 'livemode', 'object_type', 'object_id', 'provider_created', 'api_version'] as const).some((k) => a[k] !== b[k]);
}
