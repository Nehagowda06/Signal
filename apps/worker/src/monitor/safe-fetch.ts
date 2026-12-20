import { Resolver } from 'node:dns';
import { request as httpRequest, type ClientRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { Socket } from 'node:net';
import { CORS_LIMITS, CORS_METHODS, HEADER_NAME_RE, isOrigin, isPublicAddress, validateTargetUrl, type CorsHeaders, type CorsMethod, type FetchErrorCode } from '@signal/shared';

// safeFetch = the ONLY egress for customer-supplied URLs (I9). Lint forbids every other http client outside the SDK.
// Per hop (initial URL and each redirect): parse + validate the URL → resolve A+AAAA ONCE → ALL addresses must be public
// → connect to a validated IP ONLY (pinned; TLS servername + Host header = original name; no second resolution, so DNS
// rebinding has nothing to flip). Redirects are manual (max N, never https→http, every hop re-validated).
// Output is COARSE: a fixed code, never resolver/OS/internal text. Every blocked reason is the same code, and blocked
// results are padded to a minimum latency so timing is not an oracle for "this internal name exists".
// The network firewall (private + metadata ranges denied, no cloud role, non-root) is the second layer: deploy phase.

export type FetchFailure = FetchErrorCode | 'dns_unavailable';

export type FetchOutcome =
  | { ok: true; status: number; ms: number; bytes: number; redirects: number; body: Buffer | null; encoded: boolean; cors?: CorsHeaders }
  | { ok: false; code: FetchFailure; ms: number; status: number | null };

export interface DnsResolver {
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
}

export interface SafeFetchOptions {
  allowedPorts: readonly number[];
  /** TEST ONLY (config refuses it in production): skip the public-address requirement. */
  allowPrivate: boolean;
  /** TEST SEAM: replaces the "address is public" rule (e.g. admit loopback only, to reach a local fake server). Never set in prod. */
  addressPolicy?: ((ip: string) => boolean) | undefined;
  /** TEST SEAM: extra CA for TLS verification (local self-signed server). Verification stays ON. Never set in prod. */
  ca?: string | Buffer | undefined;
  resolver: DnsResolver;
  dnsTimeoutMs: number;
  connectTimeoutMs: number;
  tlsTimeoutMs: number;
  firstByteTimeoutMs: number;
  maxRedirects: number;
  maxAddresses: number;
  bodyCapBytes: number;
  /** Blocked results take at least this long (no timing oracle). */
  blockedDelayMs: number;
  userAgent: string;
}

export interface FetchRequest {
  url: string;
  /** Needed for JSON assertions. False → the response is dropped right after the headers. */
  readBody: boolean;
  /** Total deadline: DNS + connect + TLS + first byte + body + redirects. */
  totalMs: number;
  /**
   * P3.6 CORS check: ask as a browser on `origin` would. Only GET and OPTIONS exist, only these three headers can be added,
   * no body is sent or read and a redirect is NOT followed (browsers refuse a redirected preflight). Returns the CORS headers.
   */
  cors?: { method: 'GET' | 'OPTIONS'; origin: string; requestMethod: CorsMethod; requestHeaders: readonly string[] } | undefined;
}

export type SafeFetch = (req: FetchRequest) => Promise<FetchOutcome>;

/** Resolver over node:dns (c-ares, direct DNS queries: /etc/hosts is NOT consulted). NXDOMAIN/NODATA/SERVFAIL = [] (the target's problem); resolver down = throws (ours). */
export function createDnsResolver(timeoutMs: number, servers: readonly string[] = []): DnsResolver {
  const r = new Resolver({ timeout: timeoutMs, tries: 1 });
  if (servers.length > 0) r.setServers([...servers]);
  const wrap = (fn: (cb: (err: NodeJS.ErrnoException | null, a: string[]) => void) => void): Promise<string[]> => new Promise((ok, fail) => {
    fn((err, a) => {
      if (!err) ok(a);
      else if (err.code === 'ENOTFOUND' || err.code === 'ENODATA' || err.code === 'ESERVFAIL') ok([]);
      else fail(err);
    });
  });
  return {
    resolve4: (h) => wrap((cb) => { r.resolve4(h, cb); }),
    resolve6: (h) => wrap((cb) => { r.resolve6(h, cb); }),
  };
}

class Stop extends Error {
  constructor(readonly code: FetchFailure, readonly status: number | null = null) {
    super(code);
  }
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);
const TLS_CODES = /^(ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|UNABLE_TO_|SELF_SIGNED|ERR_OSSL|EPROTO|HANDSHAKE)/;

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  const timer = new Promise<never>((_, reject) => { t = setTimeout(() => { reject(onTimeout()); }, ms); });
  return Promise.race([p, timer]).finally(() => { clearTimeout(t); });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createSafeFetch(o: SafeFetchOptions): SafeFetch {
  async function resolveHost(hostname: string, deadlineMs: number): Promise<string[]> {
    const budget = Math.max(1, Math.min(o.dnsTimeoutMs, deadlineMs));
    let lists: string[][];
    try {
      lists = await withTimeout(Promise.all([o.resolver.resolve4(hostname), o.resolver.resolve6(hostname)]), budget, () => new Stop('dns_unavailable'));
    } catch (err) {
      if (err instanceof Stop) throw err;
      throw new Stop('dns_unavailable'); // resolver down/refused/timeout: OUR side → internal_error upstream, never a customer alert
    }
    const all = [...new Set(lists.flat())];
    if (all.length === 0) throw new Stop('dns_fail');
    return all.slice(0, o.maxAddresses);
  }

  /** One request to ONE pinned address. Resolves with the response (body not yet read) or throws Stop. */
  function connectOnce(target: { url: URL; hostname: string; port: number; literal: boolean }, ip: string, deadline: number, cors: FetchRequest['cors']): Promise<{ res: IncomingMessage; req: ClientRequest }> {
    return new Promise((ok, fail) => {
      const https = target.url.protocol === 'https:';
      const defaultPort = https ? 443 : 80;
      const hostHeader = (target.hostname.includes(':') ? `[${target.hostname}]` : target.hostname) + (target.port === defaultPort ? '' : `:${target.port}`);
      let done = false;
      const timer: { phase?: NodeJS.Timeout; total?: NodeJS.Timeout } = {};
      const finish = (fn: () => void): void => {
        if (done) return;
        done = true;
        clearTimeout(timer.phase);
        clearTimeout(timer.total);
        fn();
      };
      const headers = {
        Host: hostHeader, 'User-Agent': o.userAgent, Accept: 'application/json', 'Accept-Encoding': 'identity', Connection: 'close',
        ...(cors === undefined ? {} : { Origin: cors.origin }),
        ...(cors?.method === 'OPTIONS' ? {
          'Access-Control-Request-Method': cors.requestMethod,
          ...(cors.requestHeaders.length === 0 ? {} : { 'Access-Control-Request-Headers': cors.requestHeaders.map((h) => h.toLowerCase()).sort().join(',') }),
        } : {}),
      };
      const opts = {
        host: ip, port: target.port, method: cors?.method === 'OPTIONS' ? 'OPTIONS' : 'GET', path: `${target.url.pathname}${target.url.search}`, headers, agent: false, setHost: false,
        ...(https ? { servername: target.literal ? undefined : target.hostname, minVersion: 'TLSv1.2' as const, ...(o.ca === undefined ? {} : { ca: o.ca }) } : {}),
      };
      const req = (https ? httpsRequest : httpRequest)(opts);
      const stop = (code: FetchFailure): void => { finish(() => { req.destroy(); fail(new Stop(code)); }); };
      // One timer per phase (connect → TLS → first byte), each capped by what is left of the total deadline.
      const setPhase = (ms: number, code: FetchFailure): void => {
        clearTimeout(timer.phase);
        timer.phase = setTimeout(() => { stop(code); }, Math.max(1, Math.min(ms, deadline - Date.now())));
      };
      timer.total = setTimeout(() => { stop('timeout'); }, Math.max(1, deadline - Date.now()));
      setPhase(o.connectTimeoutMs, 'connect_fail');
      req.on('socket', (sock: Socket) => {
        sock.once('connect', () => { if (https) setPhase(o.tlsTimeoutMs, 'tls_fail'); else setPhase(o.firstByteTimeoutMs, 'timeout'); });
        if (https) sock.once('secureConnect', () => { setPhase(o.firstByteTimeoutMs, 'timeout'); });
      });
      req.on('response', (res) => { finish(() => { ok({ res, req }); }); });
      req.on('error', (err: NodeJS.ErrnoException) => { stop(TLS_CODES.test(err.code ?? '') ? 'tls_fail' : 'connect_fail'); });
      req.end();
    });
  }

  async function readBody(res: IncomingMessage, deadline: number): Promise<{ body: Buffer; bytes: number }> {
    const declared = Number(res.headers['content-length']);
    if (Number.isFinite(declared) && declared > o.bodyCapBytes) {
      res.destroy();
      throw new Stop('too_large');
    }
    return new Promise((ok, fail) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const t = setTimeout(() => { res.destroy(); fail(new Stop('timeout')); }, Math.max(1, deadline - Date.now()));
      res.on('data', (c: Buffer) => {
        total += c.length;
        if (total > o.bodyCapBytes) {
          clearTimeout(t);
          res.destroy();
          fail(new Stop('too_large'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => { clearTimeout(t); ok({ body: Buffer.concat(chunks), bytes: total }); });
      res.on('error', () => { clearTimeout(t); fail(new Stop('connect_fail')); });
      res.on('close', () => { clearTimeout(t); if (!res.complete) fail(new Stop('connect_fail')); });
    });
  }

  // Header values are checked here again: nothing but a well-formed origin, method and header names can reach the wire.
  const validCors = (c: NonNullable<FetchRequest['cors']>): boolean =>
    isOrigin(c.origin) && (CORS_METHODS as readonly string[]).includes(c.requestMethod) &&
    c.requestHeaders.length <= CORS_LIMITS.headersMax && c.requestHeaders.every((h) => HEADER_NAME_RE.test(h));

  const corsHeaders = (res: IncomingMessage): CorsHeaders => {
    const one = (name: string): string | null => {
      const v = res.headers[name];
      return typeof v === 'string' ? v.slice(0, CORS_LIMITS.valueMax) : null;
    };
    return {
      allowOrigin: one('access-control-allow-origin'), allowCredentials: one('access-control-allow-credentials'),
      allowMethods: one('access-control-allow-methods'), allowHeaders: one('access-control-allow-headers'),
    };
  };

  async function run(req: FetchRequest, started: number): Promise<FetchOutcome> {
    if (req.cors !== undefined && !validCors(req.cors)) throw new Stop('blocked_target');
    const deadline = Date.now() + req.totalMs;
    let current = req.url;
    let redirects = 0;
    for (;;) {
      const v = validateTargetUrl(current, { allowedPorts: o.allowedPorts, allowPrivate: o.allowPrivate });
      if (!v.ok) throw new Stop('blocked_target');
      const addrs = v.literal ? [v.literal.address] : await resolveHost(v.hostname, deadline - Date.now());
      const allowed = o.addressPolicy ?? ((a: string): boolean => o.allowPrivate || isPublicAddress(a));
      if (!addrs.every((a) => allowed(a))) throw new Stop('blocked_target');
      const target = { url: v.url, hostname: v.hostname, port: v.port, literal: v.literal !== null };
      let hop: { res: IncomingMessage; req: ClientRequest } | undefined;
      let last: Stop | undefined;
      for (const ip of addrs) {
        try {
          hop = await connectOnce(target, ip, deadline, req.cors);
          break;
        } catch (err) {
          if (!(err instanceof Stop)) throw err;
          last = err;
          if (err.code !== 'connect_fail') break; // timeout / tls: another address will not help within the deadline
        }
      }
      if (!hop) throw last ?? new Stop('connect_fail');
      const { res } = hop;
      const status = res.statusCode ?? 0;
      if (req.cors !== undefined) {
        res.destroy();
        return { ok: true, status, ms: Math.round(performance.now() - started), bytes: 0, redirects, body: null, encoded: false, cors: corsHeaders(res) };
      }
      if (REDIRECT.has(status) && typeof res.headers.location === 'string') {
        res.destroy();
        if (redirects >= o.maxRedirects) throw new Stop('too_many_redirects', status);
        let next: URL;
        try {
          next = new URL(res.headers.location, v.url);
        } catch {
          throw new Stop('blocked_target', status); // unusable Location: do not guess
        }
        if (v.url.protocol === 'https:' && next.protocol !== 'https:') throw new Stop('blocked_target', status);
        redirects++;
        current = next.href;
        continue;
      }
      if (!req.readBody) {
        res.destroy();
        return { ok: true, status, ms: Math.round(performance.now() - started), bytes: 0, redirects, body: null, encoded: false };
      }
      const enc = res.headers['content-encoding'];
      try {
        const { body, bytes } = await readBody(res, deadline);
        // We asked for identity. A server that compresses anyway is NOT decoded (no inflate = no zip bomb): bad_json upstream.
        return { ok: true, status, ms: Math.round(performance.now() - started), bytes, redirects, body, encoded: enc !== undefined && enc !== 'identity' };
      } catch (err) {
        if (err instanceof Stop) throw new Stop(err.code, status);
        throw err;
      }
    }
  }

  return async (req) => {
    const started = performance.now();
    const ms = (): number => Math.round(performance.now() - started);
    try {
      return await run(req, started);
    } catch (err) {
      const stop = err instanceof Stop ? err : new Stop('connect_fail');
      if (stop.code === 'blocked_target') {
        const wait = o.blockedDelayMs - ms();
        if (wait > 0) await sleep(wait);
      }
      return { ok: false, code: stop.code, ms: ms(), status: stop.status };
    }
  };
}
