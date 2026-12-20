/** Public types. Everything optional has a safe default; nothing here can break the host app. */
export type Provider = 'stripe' | 'resend' | 'github' | `custom:${string}`;
export type DeployEnv = 'production' | 'preview' | 'development' | 'unknown';
export type DeliveryMode = 'waitUntil' | 'await' | 'background';

export interface MonitorOptions {
  /** Server secret `sig_<test|live>_…`. Never ship to a browser (the SDK refuses to run there). Falls back to getEnv('SIGNAL_API_KEY'). */
  apiKey?: string;
  /** Base URL of the ingest API, e.g. `https://ingest.example.com`. https only (http allowed for localhost). Falls back to getEnv('SIGNAL_INGEST_URL'). */
  ingestUrl?: string;
  release?: string;
  deployEnv?: DeployEnv;
  /** Env reader (the SDK never touches `process`): `(n) => Deno.env.get(n)` / `(n) => process.env[n]`. */
  getEnv?: (name: string) => string | undefined;
  /** Keeps the runtime alive until telemetry is sent (Supabase `EdgeRuntime.waitUntil` is auto-detected; Vercel: pass `waitUntil` from `@vercel/functions`). */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** Default: `waitUntil` if available, else `await` (bounded flush before your handler returns). */
  delivery?: DeliveryMode;
  timeouts?: {
    /** Per ingest request (default 3000). */
    requestMs?: number;
    /** Max extra latency added by delivery `await` / `flush()` (default 2000). */
    flushMs?: number;
    /** A handler still running after this long sends its `start` early, so a crash/timeout mid-handler is detectable (default 250; 0 = immediately). */
    earlyStartMs?: number;
  };
  limits?: {
    maxBufferRecords?: number; // default 500
    maxBufferBytes?: number; // default 262144
    maxInFlight?: number; // default 2
    maxAttempts?: number; // per record, default 4
  };
  /** Opt-in: report unhandled rejections to sdk_health. CHANGES host crash semantics (adds a listener). Default false. */
  captureUnhandled?: boolean;
  /** Receives SDK warnings (rate-limited, never contain secrets). Default console.warn. */
  onWarn?: (message: string) => void;
  /** Test hooks (clock, randomness, fetch). Not part of the stable API. */
  internals?: Partial<Internals>;
}

export interface Internals {
  fetch: typeof fetch;
  /** Monotonic-ish ms clock (durations, backoff). */
  now: () => number;
  /** Wall clock ms (started_at). */
  wall: () => number;
  random: () => number;
  uuid: () => string;
  backoffBaseMs: number;
  backoffCapMs: number;
  /** Upper bound honored for Retry-After. */
  maxRetryAfterMs: number;
}

export interface WebhookOptions {
  provider: Provider;
  /** Reads event identity for a provider whose events are not Stripe-shaped. Its `id` replaces `provider`. */
  adapter?: ProviderAdapter;
}

/** A provider plugged in from outside (P4.6): no change to the SDK is needed to add one. */
export interface ProviderAdapter {
  id: Provider;
  /** Identity from what YOUR verifier returned. Return undefined when there is none. */
  extractMeta: (verified: unknown) => EventMeta | undefined;
}

export interface VerifyOptions<T = unknown> {
  /** Extract event identity from what your verifier returned (default handles Stripe-shaped events). */
  event?: (verified: T) => EventMeta | undefined;
}

export interface EventMeta {
  event_id?: string;
  event_type?: string;
  livemode?: boolean | null;
  object_type?: string;
  object_id?: string;
  /** The provider's creation time of the event, unix seconds. */
  provider_created?: number;
  /** The provider API version the event was rendered with. */
  api_version?: string;
  /** Mark this delivery as a test/synthetic (ignored by detectors). */
  synthetic?: boolean;
}

/** What your app needs an outside API to answer. Judged in your app; only the verdict and key names are reported. */
export interface Expectation {
  /** Accepted statuses. Default: any 2xx. */
  status?: readonly number[];
  contentType?: 'json';
  /** Keys that must be there, with their type: `{ id: 'string', 'data.items[].price': 'number' }`. */
  shape?: Readonly<Record<string, 'string' | 'number' | 'boolean' | 'object' | 'array' | 'null'>>;
}

export interface FetchOptions {
  /** Opt-in: abort after N ms (the SDK never changes your timeouts unless you ask). */
  timeoutMs?: number;
  /** Report when the reply is not what your app expects. */
  expect?: Expectation;
}

export interface DbOptions {
  /** Fewer rows than this (and no error) is reported as a failed step. Needs `.select()` or a `count` option on the write, else the result shows no rows and nothing is judged. Whole number ≥ 1. */
  expectRows?: number;
}

export interface WebhookContext {
  /** Run YOUR signature verifier. Return value and thrown error pass through untouched. The SDK never sees your signing secret or the body. */
  verify<T>(fn: () => T, options?: VerifyOptions<Awaited<T>>): T;
  /** Time a unit of work; records ok/fail + ms; rethrows the original error. */
  step<T>(name: string, fn: () => T | Promise<T>): Promise<T>;
  /**
   * Report the result of a Supabase call (`{ data, error, count, status }`, not imported: duck-typed) as a step.
   * `error` → failed step with its Postgres/PostgREST code (no error text is sent); fewer rows than `expectRows` → failed step.
   * Returns your result untouched and never throws: keep handling `error` yourself.
   */
  db<T>(stepName: string, result: T, options?: DbOptions): T;
  /** Call when your handler dedupes (already processed). Not an incident: proof your dedupe works. */
  skippedDuplicate(): void;
  /** Add identity the verifier result did not carry. Only used after a successful `verify`. */
  meta(meta: EventMeta): void;
  /** fetch() that also reports host (never path/query), status, ms, timeout_set. Response and errors are returned untouched. */
  fetch(label: string, input: string | URL | Request, init?: RequestInit, options?: FetchOptions): Promise<Response>;
}

/** Reads one environment variable: `(n) => Deno.env.get(n)` / `(n) => process.env[n]`. May throw (e.g. a runtime without permission): that name is then not judged. */
export type EnvGetter = (name: string) => string | undefined;

export interface ConfigSpec {
  /** Names of environment variables the app needs. */
  env?: readonly string[];
  /** Addresses from your settings, keyed by a label you choose. Only the host name and scheme are sent. */
  urls?: Readonly<Record<string, string | undefined>>;
}

export interface RouteAdapterOptions {
  /** Also report the STRUCTURE of JSON answers (key names and types, never values), to spot mixed response shapes. Default false. */
  shape?: boolean;
  /** Your platform's time limit for one request, in seconds. Lets Signal warn when you get close and notice killed requests. */
  maxDurationSeconds?: number;
}

export interface RouteOptions extends RouteAdapterOptions {
  /** The route as declared, e.g. `/api/users/[id]` or `/users/:id`. Never a real path with ids in it. */
  name: string;
}

/** What the Fastify hooks read from its request and reply. */
export interface FastifyRequestLike extends NodeRequestLike {
  routeOptions?: { url?: string } | undefined;
  routerPath?: string | undefined;
}

/** The parts of a Node / Express request and response the adapters read. Duck-typed: the SDK imports nothing. */
export interface NodeRequestLike {
  method?: string | undefined;
  baseUrl?: string | undefined;
  route?: { path?: unknown } | undefined;
}
export interface NodeResponseLike {
  statusCode?: number | undefined;
  once(event: string, listener: () => void): unknown;
  getHeader?(name: string): unknown;
  /** Express's and Next's `res.json`: only watched when `shape` is on. */
  json?: unknown;
}
export interface FastifyLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- hook signatures differ per hook name
  addHook(name: string, hook: (...args: any[]) => void): unknown;
}

export interface FlushResult {
  /** Records still buffered or in flight when flush returned. */
  pending: number;
  dropped: number;
}

export interface PingResult {
  ok: boolean;
  environment?: 'test' | 'live';
  /** Stable reason on failure: `disabled`, `auth`, `http_<status>`, `timeout`, `network`. */
  error?: string;
}

export interface TestEventResult {
  ok: boolean;
  deliveryId: string;
}

export interface MonitorStats {
  enabled: boolean;
  buffered: number;
  sent: number;
  dropped: number;
  retried: number;
  /** Records the server refused as invalid. */
  rejected: number;
  lastErrorCode: string | undefined;
}

export interface Monitor {
  readonly enabled: boolean;
  /** Wrap a webhook handler. The wrapped function returns your handler's result and throws your handler's ORIGINAL error. */
  webhook<A extends unknown[], R>(options: WebhookOptions, handler: (ctx: WebhookContext, ...args: A) => R | Promise<R>): (...args: A) => Promise<R>;
  /**
   * Same as `webhook()` for a server handler that takes the platform's `Request` first (Deno.serve / serve): returns `(request) => Promise<Response>`.
   * `handler(request, ctx)` gets the same `ctx` as in `webhook()`. The Response you return is passed back untouched (the same object) and its
   * status is recorded (≥ 400 = failed); an uncaught throw is recorded as a failed delivery and your ORIGINAL error is rethrown, so the platform
   * still answers 500. The request body is never read or cloned. Never throws on its own.
   */
  edge<A extends unknown[], R>(options: WebhookOptions, handler: (request: Request, ctx: WebhookContext, ...rest: A) => R | Promise<R>): (request: Request, ...rest: A) => Promise<R>;
  /**
   * Track an API route that takes a `Request` and returns a `Response` (Next.js App Router, Edge, Hono):
   * `export const POST = monitor.route({ name: '/api/pay' }, handler)`. Reports route, method, status and time. Never the path, query or body.
   * Your Response and your errors pass through untouched. On serverless, pass `waitUntil` so reporting does not delay answers.
   */
  route<A extends unknown[], R>(options: RouteOptions, handler: (request: Request, ...rest: A) => R | Promise<R>): (request: Request, ...rest: A) => Promise<R>;
  /** Same for a plain Node handler `(req, res)`, e.g. a Next.js Pages Router API route. */
  nodeRoute<Q extends NodeRequestLike, S extends NodeResponseLike, R>(options: RouteOptions, handler: (req: Q, res: S) => R): (req: Q, res: S) => R;
  /** Express middleware for every route: `app.use(monitor.express())` before your routes. Uses the route template Express matched. */
  express(options?: RouteAdapterOptions): (req: NodeRequestLike, res: NodeResponseLike, next: (err?: unknown) => void) => void;
  /** Fastify plugin for every route: `await app.register(monitor.fastify())`. */
  fastify(options?: RouteAdapterOptions): (app: FastifyLike, opts: unknown, done: () => void) => void;
  /**
   * Checks that these environment variables have a value (not undefined, not empty) and reports which do not: NAMES only, never values.
   * Call it once when your function starts: `const missing = await monitor.requireEnv(['STRIPE_SECRET_KEY'], (n) => Deno.env.get(n))`.
   * Without `getter` it uses the `getEnv` option. A name the getter throws on is not judged. Returns the missing names; never throws.
   */
  requireEnv(names: readonly string[], getter?: EnvGetter): Promise<string[]>;
  /**
   * Like requireEnv, and also checks addresses: Signal flags a localhost, tunnel, preview or http address where the app is deployed.
   * Sends names, labels, host names and schemes: never a value, path, query or credential. Returns the missing names; never throws.
   * `await monitor.checkConfig({ env: ['STRIPE_SECRET_KEY'], urls: { APP_URL: process.env.APP_URL } })`
   */
  checkConfig(spec: ConfigSpec, getter?: EnvGetter): Promise<string[]>;
  /**
   * fetch() for calls outside a webhook handler that you want checked: `await monitor.fetch('rates', url, {}, { expect: { shape: { rate: 'number' } } })`.
   * The Response and errors are returned untouched.
   */
  fetch(label: string, input: string | URL | Request, init?: RequestInit, options?: FetchOptions): Promise<Response>;
  /** Proves the key + URL work and which environment the key feeds. Never throws. */
  ping(): Promise<PingResult>;
  /** Sends one synthetic delivery (ignored by detectors) and waits for the server to accept it. Never throws. */
  sendTestEvent(): Promise<TestEventResult>;
  /** Send what is buffered, bounded by `timeouts.flushMs`. Never throws. */
  flush(): Promise<FlushResult>;
  /** flush() then stop recording. Handlers keep working untouched. */
  close(): Promise<FlushResult>;
  stats(): MonitorStats;
}
