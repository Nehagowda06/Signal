// In-process ingest counters (P1.10), read by /internal/metrics. Codes come from our fixed error list → bounded.

export interface IngestMetrics {
  accepted(records: number): void;
  rejected(code: string, count?: number): void;
  snapshot(): { accepted: number; rejected: Record<string, number> };
}

export function createIngestMetrics(): IngestMetrics {
  let accepted = 0;
  const rejected = new Map<string, number>();
  return {
    accepted(records) { accepted += records; },
    rejected(code, count = 1) { if (count > 0) rejected.set(code, (rejected.get(code) ?? 0) + count); },
    snapshot: () => ({ accepted, rejected: Object.fromEntries(rejected) }),
  };
}
