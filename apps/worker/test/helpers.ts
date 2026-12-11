import { randomUUID } from 'node:crypto';
import { applyBatch, withIngestTx, type ApplyContext, type Pool } from '@signal/db';
import { createTestTenant, type TestDatabase } from '@signal/db/testing';
import type { IngestRecord } from '@signal/shared';
import type { DetectContext } from '../src/detectors';

export const NOW = new Date('2026-12-10T12:00:00.000Z');
export const at = (ms: number): Date => new Date(NOW.getTime() + ms);

export const SETTINGS = {
  slowRatio: 0.8, outboundSlowMs: 5000, incompleteDefaultDeadlineMs: 300_000, incompleteTimeoutMultiplier: 3, incompleteGraceMs: 60_000,
} as const;
export const detectCtx = (now: Date = NOW): DetectContext => ({ now, ...SETTINGS });

export type Tenant = Awaited<ReturnType<typeof createTestTenant>>;

export interface Env {
  db: TestDatabase;
  api: Pool;
  worker: Pool;
  q<R extends Record<string, unknown>>(sql: string, p?: unknown[]): Promise<R[]>;
}

export function ingest(env: Env, t: Tenant, records: IngestRecord[], now: Date = NOW): Promise<unknown> {
  const ctx: ApplyContext = { now, maxEventTypesPerProject: 200, deliveriesPerDay: 100_000, strippedFields: 0, rejectedRecords: 0 };
  return withIngestTx(env.api, t, (tx) => applyBatch(tx, records, ctx));
}

type R<K extends IngestRecord['kind']> = Extract<IngestRecord, { kind: K }>;
export const rec = {
  start: (d: string, extra: Partial<R<'start'>> = {}, provider = 'stripe'): IngestRecord => ({ kind: 'start', delivery_id: d, provider, ...extra }),
  verified: (d: string, e: string, extra: Partial<R<'verified'>> = {}, provider = 'stripe'): IngestRecord => ({
    kind: 'verified', delivery_id: d, provider, event_id: e, event_type: 'invoice.paid', livemode: false, ...extra,
  }),
  finish: (d: string, outcome: 'processed' | 'failed' | 'skipped_duplicate', extra: Partial<R<'finish'>> = {}, provider = 'stripe'): IngestRecord => ({
    kind: 'finish', delivery_id: d, provider, outcome, ...extra,
  }),
  reject: (d: string, provider = 'stripe'): IngestRecord => ({ kind: 'reject', delivery_id: d, provider, reason: 'bad_signature' }),
  call: (d: string, seq: number, extra: Partial<R<'call'>> = {}, provider = 'stripe'): IngestRecord => ({
    kind: 'call', delivery_id: d, provider, seq, method: 'GET', host: 'api.example.com', ms: 10, timeout_set: true, outcome: 'ok', ...extra,
  }),
};

/** A verified delivery that ended `outcome` for event `e`. */
export function verifiedRun(d: string, e: string, outcome: 'processed' | 'failed', extra: Partial<R<'finish'>> = {}): IngestRecord[] {
  return [rec.start(d), rec.verified(d, e), rec.finish(d, outcome, { signature: 'valid', ...extra })];
}

export const uuid = (): string => randomUUID();

export type IncidentRow = {
  id: string; kind: string; subject_key: string; status: string; occurrence_count: number; resolved_by: string | null;
  confidence: string; basis: string; previous_incident_id: string | null; severity: string;
};
export const incidents = (env: Env, t: Tenant): Promise<IncidentRow[]> =>
  env.q<IncidentRow>('SELECT * FROM incidents WHERE environment_id = $1 ORDER BY created_at, id', [t.environmentId]);
export const alertTransitions = async (env: Env, t: Tenant): Promise<string[]> =>
  (await env.q<{ payload: { transition: string } }>("SELECT payload FROM jobs WHERE project_id = $1 AND queue = 'alert'", [t.projectId])).map((x) => x.payload.transition).sort();
