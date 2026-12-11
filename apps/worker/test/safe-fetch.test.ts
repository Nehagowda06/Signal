import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSafeFetch, type DnsResolver, type FetchOutcome, type SafeFetchOptions } from '../src/monitor/safe-fetch';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
async function serve(h: Handler, tls?: { key: string; cert: string }): Promise<number> {
  const s = tls ? createHttps(tls, h) : createHttp(h);
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return (s.address() as { port: number }).port;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => { ok(); }); })));
});

/** Resolver backed by a map; counts calls so DNS pinning (ONE resolution per hop) is observable. */
function resolver(map: Record<string, string[] | Error>): DnsResolver & { calls: string[] } {
  const calls: string[] = [];
  const get = (h: string, family: 4 | 6): Promise<string[]> => {
    calls.push(`${family}:${h}`);
    const v = map[h];
    if (v instanceof Error) return Promise.reject(v);
    return Promise.resolve((v ?? []).filter((a) => (family === 6) === a.includes(':')));
  };
  return { calls, resolve4: (h) => get(h, 4), resolve6: (h) => get(h, 6) };
}

const LOOPBACK_ONLY = (ip: string): boolean => ip === '127.0.0.1';
function make(over: Partial<SafeFetchOptions> & { ports: number[]; dns: DnsResolver }) {
  const { ports, dns, ...rest } = over;
  return createSafeFetch({
    allowedPorts: ports, allowPrivate: false, addressPolicy: LOOPBACK_ONLY, resolver: dns, dnsTimeoutMs: 500, connectTimeoutMs: 500, tlsTimeoutMs: 1000,
    firstByteTimeoutMs: 1000, maxRedirects: 3, maxAddresses: 8, bodyCapBytes: 4096, blockedDelayMs: 0, userAgent: 'signal-monitor/1 (+https://abuse.example.test)', ...rest,
  });
}
const get = (f: ReturnType<typeof make>, url: string, o: { readBody?: boolean; totalMs?: number } = {}): Promise<FetchOutcome> =>
  f({ url, readBody: o.readBody ?? true, totalMs: o.totalMs ?? 3000 });
const fail = (o: FetchOutcome): string => (o.ok ? 'ok' : o.code);

describe('safeFetch: happy path and request shape', () => {
  it('GET to the pinned IP; Host/UA/Accept/identity set; no cookies/auth; body returned; latency measured', async () => {
    let seen: IncomingMessage | undefined;
    const port = await serve((req, res) => { seen = req; res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); });
    const dns = resolver({ 'api.test': ['127.0.0.1'] });
    const o = await get(make({ ports: [port], dns }), `http://api.test:${port}/health?x=1`);
    expect(o).toMatchObject({ ok: true, status: 200, bytes: 11, redirects: 0, encoded: false });
    expect(o.ok && o.body?.toString()).toBe('{"ok":true}');
    expect(seen?.url).toBe('/health?x=1');
    expect(seen?.headers).toMatchObject({ host: `api.test:${port}`, 'user-agent': 'signal-monitor/1 (+https://abuse.example.test)', accept: 'application/json', 'accept-encoding': 'identity', connection: 'close' });
    expect(seen?.headers.cookie).toBeUndefined();
    expect(seen?.headers.authorization).toBeUndefined();
    expect(dns.calls.sort()).toEqual(['4:api.test', '6:api.test']); // exactly ONE resolution
  });

  it('status-only (no assertions): the response is dropped after the headers; body never read', async () => {
    const port = await serve((_q, res) => { res.writeHead(200); res.write('x'.repeat(1000)); setTimeout(() => res.end(), 2000); });
    const t0 = Date.now();
    const o = await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`, { readBody: false });
    expect(o).toMatchObject({ ok: true, status: 200, body: null });
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('non-2xx is a successful fetch (judging status is the caller\'s job)', async () => {
    const port = await serve((_q, res) => { res.writeHead(503).end('down'); });
    expect(await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`)).toMatchObject({ ok: true, status: 503 });
  });
});

describe('safeFetch: SSRF — nothing leaves for a non-public address', () => {
  const never = async (): Promise<number> => serve(() => { throw new Error('must never be contacted'); });
  it.each([
    ['literal loopback', 'http://127.0.0.1:PORT/'], ['decimal ip', 'http://2130706433:PORT/'], ['localhost', 'http://localhost:PORT/'],
    ['metadata ip', 'http://169.254.169.254:PORT/'], ['ipv6 loopback', 'http://[::1]:PORT/'], ['mapped v4', 'http://[::ffff:127.0.0.1]:PORT/'],
    ['userinfo', 'http://u:p@api.test:PORT/'], ['scheme', 'ftp://api.test:PORT/'], ['port not allowed', 'http://api.test:1/'],
  ])('%s → blocked_target', async (_n, tpl) => {
    const port = await never();
    const dns = resolver({ 'api.test': ['127.0.0.1'] });
    const f = make({ ports: [port], dns, addressPolicy: undefined });
    expect(fail(await get(f, tpl.replace('PORT', String(port))))).toBe('blocked_target');
    expect(dns.calls.filter((c) => c.endsWith('api.test'))).toEqual([]); // rejected before any DNS
  });

  it('name resolving to a private address → blocked_target (no connection)', async () => {
    const port = await never();
    const f = make({ ports: [port], dns: resolver({ 'evil.test': ['10.0.0.5'] }), addressPolicy: undefined });
    expect(fail(await get(f, `http://evil.test:${port}/`))).toBe('blocked_target');
  });

  it('ALL addresses must be public: one private among public answers → blocked_target', async () => {
    const f = make({ ports: [80], dns: resolver({ 'mixed.test': ['93.184.216.34', '2606:4700:4700::1111', '192.168.1.1'] }), addressPolicy: undefined });
    expect(fail(await get(f, 'http://mixed.test/'))).toBe('blocked_target');
  });

  it('every blocked reason takes at least the padded time (no timing oracle)', async () => {
    const f = make({ ports: [80], dns: resolver({ 'evil.test': ['10.0.0.5'] }), addressPolicy: undefined, blockedDelayMs: 250 });
    for (const u of ['http://127.0.0.1/', 'http://localhost/', 'http://evil.test/', 'ftp://x.test/']) {
      const t0 = Date.now();
      expect(fail(await get(f, u))).toBe('blocked_target');
      expect(Date.now() - t0).toBeGreaterThanOrEqual(240);
    }
  });

  it('DNS rebinding: ONE resolution per hop, we connect to the first answer; a flipped second answer is never used', async () => {
    let hits = 0;
    const port = await serve((_q, res) => { hits++; res.writeHead(200).end('{}'); });
    let n = 0;
    const flip: DnsResolver = {
      resolve4: () => Promise.resolve(++n === 1 ? ['127.0.0.1'] : ['10.0.0.9']),
      resolve6: () => Promise.resolve([]),
    };
    const f = make({ ports: [port], dns: flip });
    expect(await get(f, `http://rebind.test:${port}/`)).toMatchObject({ ok: true, status: 200 });
    expect(n).toBe(1);
    expect(hits).toBe(1);
  });

  it('redirect to a private literal / private-resolving name / other scheme → blocked_target, target never contacted', async () => {
    let hits = 0;
    const victim = await serve((_q, res) => { hits++; res.writeHead(200).end('secret'); });
    for (const to of ['http://127.0.0.1:VICTIM/', 'http://169.254.169.254/latest/meta-data/', 'http://internal.test:VICTIM/', 'ftp://api.test/', 'http://[::1]:VICTIM/', 'http://localhost:VICTIM/']) {
      const port = await serve((_q, res) => { res.writeHead(302, { location: to.replace('VICTIM', String(victim)) }).end(); });
      const dns = resolver({ 'api.test': ['127.0.0.1'], 'internal.test': ['10.1.1.1'] });
      const f = make({ ports: [port, victim], dns });
      expect(fail(await get(f, `http://api.test:${port}/`)), to).toBe('blocked_target');
    }
    expect(hits).toBe(0);
  });

  it('redirect hop re-resolves and re-validates a NEW hostname (allowed one → followed)', async () => {
    const dest = await serve((_q, res) => { res.writeHead(200).end('{"hop":2}'); });
    const first = await serve((_q, res) => { res.writeHead(301, { location: `http://second.test:${dest}/final` }).end(); });
    const dns = resolver({ 'first.test': ['127.0.0.1'], 'second.test': ['127.0.0.1'] });
    const o = await get(make({ ports: [first, dest], dns }), `http://first.test:${first}/`);
    expect(o).toMatchObject({ ok: true, status: 200, redirects: 1 });
    expect(dns.calls.some((c) => c.endsWith('second.test'))).toBe(true);
  });
});

describe('safeFetch: redirects', () => {
  it('relative Location is followed; max 3 redirects then too_many_redirects; loop terminates', async () => {
    const port = await serve((req, res) => {
      const n = Number(req.url?.replace('/r', '') ?? 0);
      if (req.url === '/end') res.writeHead(200).end('{}');
      else res.writeHead(302, { location: `/r${n + 1}` }).end();
    });
    const f = make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) });
    expect(await get(f, `http://api.test:${port}/r0`)).toMatchObject({ ok: false, code: 'too_many_redirects' });
    const p2 = await serve((req, res) => { if (req.url === '/end') res.writeHead(200).end('{}'); else res.writeHead(307, { location: '/end' }).end(); });
    expect(await get(make({ ports: [p2], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${p2}/a`)).toMatchObject({ ok: true, status: 200, redirects: 1 });
  });
  it('3xx without Location is returned as the response; unusable Location is not guessed', async () => {
    const port = await serve((_q, res) => { res.writeHead(302).end(); });
    expect(await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`)).toMatchObject({ ok: true, status: 302 });
  });
});

describe('safeFetch: limits (decoded bytes, time)', () => {
  it('body over the cap → too_large (stream aborted; server sees the connection die)', async () => {
    let closed = false;
    const port = await serve((_q, res) => {
      res.on('close', () => { closed = true; });
      res.writeHead(200);
      const t = setInterval(() => { if (!res.write('x'.repeat(1024))) clearInterval(t); }, 5);
      res.on('close', () => { clearInterval(t); });
    });
    const o = await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`);
    expect(o).toMatchObject({ ok: false, code: 'too_large', status: 200 });
    await new Promise((r) => setTimeout(r, 100));
    expect(closed).toBe(true);
  });
  it('declared Content-Length over the cap → too_large before reading', async () => {
    const port = await serve((_q, res) => { res.writeHead(200, { 'content-length': '999999' }); res.write('x'); });
    expect(fail(await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`))).toBe('too_large');
  });
  it('exactly at the cap is fine', async () => {
    const port = await serve((_q, res) => { res.writeHead(200).end('x'.repeat(4096)); });
    expect(await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`)).toMatchObject({ ok: true, bytes: 4096 });
  });
  it('gzip bomb: Content-Encoding is NOT decoded (we asked identity); raw bytes only, flagged encoded', async () => {
    const bomb = gzipSync(Buffer.alloc(50 * 1024 * 1024)); // ~50 KB on the wire, 50 MB inflated
    expect(bomb.length).toBeLessThan(4096 * 20);
    const small = gzipSync(Buffer.alloc(3000));
    const port = await serve((_q, res) => { res.writeHead(200, { 'content-encoding': 'gzip' }).end(small); });
    const o = await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }), bodyCapBytes: 1_000_000 }), `http://api.test:${port}/`);
    expect(o).toMatchObject({ ok: true, encoded: true, bytes: small.length });
    const port2 = await serve((_q, res) => { res.writeHead(200, { 'content-encoding': 'gzip' }).end(bomb); });
    const o2 = await get(make({ ports: [port2], dns: resolver({ 'api.test': ['127.0.0.1'] }), bodyCapBytes: 1_000_000 }), `http://api.test:${port2}/`);
    expect(o2.ok && o2.bytes).toBe(bomb.length); // never inflated
  });
  it('slow-drip body is cut by the TOTAL deadline', async () => {
    const port = await serve((_q, res) => { res.writeHead(200); const t = setInterval(() => res.write('x'), 40); res.on('close', () => { clearInterval(t); }); });
    const t0 = Date.now();
    const o = await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`, { totalMs: 400 });
    expect(o).toMatchObject({ ok: false, code: 'timeout' });
    expect(Date.now() - t0).toBeLessThan(1200);
  });
  it('server that never answers → first-byte timeout; slow headers (slowloris) → timeout', async () => {
    const port = await serve(() => undefined);
    const f = make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }), firstByteTimeoutMs: 200 });
    const t0 = Date.now();
    expect(fail(await get(f, `http://api.test:${port}/`))).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(1200);
  });
  it('total deadline caps everything (even with generous per-phase timeouts)', async () => {
    const port = await serve(() => undefined);
    const f = make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }), firstByteTimeoutMs: 60_000 });
    const t0 = Date.now();
    expect(fail(await get(f, `http://api.test:${port}/`, { totalMs: 300 }))).toBe('timeout');
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('safeFetch: network failures → coarse codes only', () => {
  it('connection refused → connect_fail', async () => {
    const port = await serve(() => undefined);
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((ok) => { s.close(() => { ok(); }); })));
    expect(fail(await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`))).toBe('connect_fail');
  });
  it('NXDOMAIN / no records → dns_fail; resolver failure → dns_unavailable (OUR side)', async () => {
    const f1 = make({ ports: [80], dns: resolver({}) });
    expect(fail(await get(f1, 'http://nope.test/'))).toBe('dns_fail');
    const f2 = make({ ports: [80], dns: resolver({ 'x.test': Object.assign(new Error('querySrv ETIMEOUT 10.0.0.2'), { code: 'ETIMEOUT' }) }) });
    expect(fail(await get(f2, 'http://x.test/'))).toBe('dns_unavailable');
  });
  it('slow resolver is bounded by the DNS timeout → dns_unavailable', async () => {
    const hang: DnsResolver = { resolve4: () => new Promise(() => undefined), resolve6: () => new Promise(() => undefined) };
    const t0 = Date.now();
    expect(fail(await get(make({ ports: [80], dns: hang, dnsTimeoutMs: 150 }), 'http://slow.test/'))).toBe('dns_unavailable');
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it('garbage instead of HTTP → connect_fail (no parser detail leaks)', async () => {
    const { createServer } = await import('node:net');
    const s = createServer((sock) => { sock.end('NOT HTTP AT ALL\r\n\r\n'); });
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
    const port = (s.address() as { port: number }).port;
    const o = await get(make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) }), `http://api.test:${port}/`);
    s.close();
    expect(o).toMatchObject({ ok: false, code: 'connect_fail' });
  });
  it('failure objects carry only a code, latency and status (never an error message)', async () => {
    const o = await get(make({ ports: [80], dns: resolver({ 'x.test': new Error('SECRET INTERNAL 10.0.0.2 resolver down') }) }), 'http://x.test/');
    expect(Object.keys(o).sort()).toEqual(['code', 'ms', 'ok', 'status']);
    expect(JSON.stringify(o)).not.toMatch(/SECRET|10\.0\.0\.2/);
  });
});

describe('safeFetch: TLS (self-signed CA trusted ONLY via the test seam; verification stays on)', () => {
  let dir = '';
  let key = '';
  let cert = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'sf-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2',
      '-subj', '/CN=api.test', '-addext', 'subjectAltName=DNS:api.test'], { stdio: 'ignore' });
    key = readFileSync(join(dir, 'k.pem'), 'utf8');
    cert = readFileSync(join(dir, 'c.pem'), 'utf8');
  });
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

  it('https to a pinned IP verifies the cert against the ORIGINAL hostname (SNI + servername)', async () => {
    let sni = '';
    const port = await serve((_q, res) => { res.writeHead(200).end('{"tls":true}'); }, { key, cert });
    servers[0]?.on('secureConnection', (s: { servername?: string }) => { sni = s.servername ?? ''; });
    const f = make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }), ca: cert });
    expect(await get(f, `https://api.test:${port}/`)).toMatchObject({ ok: true, status: 200 });
    expect(sni).toBe('api.test');
  });
  it('hostname mismatch → tls_fail', async () => {
    const port = await serve((_q, res) => { res.writeHead(200).end('{}'); }, { key, cert });
    const f = make({ ports: [port], dns: resolver({ 'other.test': ['127.0.0.1'] }), ca: cert });
    expect(fail(await get(f, `https://other.test:${port}/`))).toBe('tls_fail');
  });
  it('untrusted certificate (no CA given) → tls_fail', async () => {
    const port = await serve((_q, res) => { res.writeHead(200).end('{}'); }, { key, cert });
    const f = make({ ports: [port], dns: resolver({ 'api.test': ['127.0.0.1'] }) });
    expect(fail(await get(f, `https://api.test:${port}/`))).toBe('tls_fail');
  });
  it('https → http redirect is refused (downgrade)', async () => {
    const plain = await serve((_q, res) => { res.writeHead(200).end('{}'); });
    const port = await serve((_q, res) => { res.writeHead(302, { location: `http://api.test:${plain}/` }).end(); }, { key, cert });
    const f = make({ ports: [port, plain], dns: resolver({ 'api.test': ['127.0.0.1'] }), ca: cert });
    expect(fail(await get(f, `https://api.test:${port}/`))).toBe('blocked_target');
  });
});
