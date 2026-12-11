import { createHash } from 'node:crypto';

/** Canonical JSON: keys sorted, undefined dropped. Same value → same bytes → deterministic merge tie-break (I6). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v ?? null)).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const o = value as Record<string, unknown>;
    const parts = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`);
    return `{${parts.join(',')}}`;
  }
  if (value === undefined) return 'null';
  return JSON.stringify(value);
}

export const canonHash = (value: unknown): string => createHash('sha256').update(canonicalJson(value)).digest('hex');
