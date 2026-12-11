import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { countStripped, ingestEnvelope, ingestRecord, type IngestRecord } from '@signal/shared';
import { createMonitor, type Monitor, type MonitorOptions } from '../src';

export const KEY = `sig_test_${'A'.repeat(43)}`;

export type Mode =
  | { kind: 'ok' }
  | { kind: 'status'; status: number; retryAfter?: string; body?: string }
  | { kind: 'slow'; ms: number }
  | { kind: 'malformed' }
  | { kind: 'destroy' };

export interface Stub {
  url: string;
  /** Valid records received (after zod). */
  records: IngestRecord[];
  /** Raw envelopes + auth headers as received. */
  requests: { auth: string | undefined; ts: number; count: number }[];
  /** Records the contract (zod) refused, and unknown fields stripped. */
  invalid: unknown[];
  stripped: number;
  mode: Mode;
  /** Scripted per-request modes (consumed first). */
  script: Mode[];
  close: () => Promise<void>;
}

/** Local ingest stub: same zod contract as the real API (packages/shared), scripted failures. */
export async function startStub(): Promise<Stub> {
  const stub: Stub = { url: '', records: [], requests: [], invalid: [], stripped: 0, mode: { kind: 'ok' }, script: [], close: async () => undefined };
  const process_ = (body: string): { index: number; status: string }[] | null => {
    try {
      const env = ingestEnvelope.safeParse(JSON.parse(body));
      if (!env.success) return null;
      return env.data.records.map((raw, index) => {
        const p = ingestRecord.safeParse(raw);
        if (!p.success) {
          stub.invalid.push(raw);
          return { index, status: 'rejected' };
        }
        stub.stripped += countStripped(raw, p.data);
        stub.records.push(p.data);
        return { index, status: 'accepted' };
      });
    } catch {
      return null;
    }
  };
  const sockets = new Set<import('node:net').Socket>();
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const mode = stub.script.shift() ?? stub.mode;
      const body = Buffer.concat(chunks).toString('utf8');
      const respond = (): void => {
        if (req.url?.split('?')[0] === '/v1/ping') {
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, environment: 'test' }));
          return;
        }
        const results = process_(body);
        if (results === null) {
          res.writeHead(400).end('{}');
          return;
        }
        const last = stub.requests.at(-1);
        if (last) last.count = results.length;
        res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ accepted: results.length, results }));
      };
      stub.requests.push({ auth: req.headers.authorization, ts: Date.now(), count: 0 });
      switch (mode.kind) {
        case 'ok': { respond(); return; }
        case 'status': return void res.writeHead(mode.status, mode.retryAfter === undefined ? {} : { 'retry-after': mode.retryAfter }).end(mode.body ?? '{}');
        case 'slow': return void setTimeout(respond, mode.ms).unref();
        case 'malformed': return void res.writeHead(202, { 'content-type': 'text/html' }).end('<html>not json');
        case 'destroy': return void req.socket.destroy();
      }
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  stub.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  stub.close = () =>
    new Promise<void>((r) => {
      for (const s of sockets) s.destroy();
      server.close(() => { r(); });
    });
  return stub;
}

export const FAST = { backoffBaseMs: 5, backoffCapMs: 20, maxRetryAfterMs: 1500 } as const;

export function monitorFor(stub: Stub, extra: Partial<MonitorOptions> = {}): Monitor {
  const warnings: string[] = [];
  const m = createMonitor({
    apiKey: KEY, ingestUrl: stub.url, delivery: 'await', onWarn: (w) => warnings.push(w),
    internals: { ...FAST, ...extra.internals }, ...extra,
  });
  (m as Monitor & { warnings?: string[] }).warnings = warnings;
  return m;
}
export const warningsOf = (m: Monitor): string[] => (m as Monitor & { warnings?: string[] }).warnings ?? [];

export const stripeEvent = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'evt_1Abc', type: 'invoice.paid', livemode: false, data: { object: { object: 'invoice', id: 'in_123' } }, ...over,
});

export const kinds = (recs: IngestRecord[]): string[] => recs.map((r) => r.kind);
export const ofKind = <K extends IngestRecord['kind']>(recs: IngestRecord[], k: K): Extract<IngestRecord, { kind: K }>[] =>
  recs.filter((r): r is Extract<IngestRecord, { kind: K }> => r.kind === k);
