import { readJson, safeKey } from './shape';
import type { Expectation } from './types';

// P4.4: judge an outside API's reply against what the app declares. Only the verdict and KEY PATHS leave; never a value.

export interface Verdict {
  result: 'match' | 'mismatch';
  reasons: ('status' | 'content_type' | 'shape' | 'network')[];
  missing: string[];
  extra: string[];
}

const PATHS = 10;
const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const clean = (path: string): string => path.split('.').map((s) => (s.endsWith('[]') ? `${safeKey(s.slice(0, -2))}[]` : safeKey(s))).join('.').slice(0, 100);

/** Value at `a.b[].c` (`[]` = the first item). found=false when a step is absent. */
function at(value: unknown, path: string): { found: boolean; value?: unknown } {
  let v = value;
  for (const step of path.split('.')) {
    const array = step.endsWith('[]');
    const name = array ? step.slice(0, -2) : step;
    if (name !== '') {
      if (typeof v !== 'object' || v === null || !Object.prototype.hasOwnProperty.call(v, name)) return { found: false };
      v = (v as Record<string, unknown>)[name];
    }
    if (array) {
      if (!Array.isArray(v)) return { found: false };
      if (v.length === 0) return { found: true, value: undefined }; // an empty list cannot contradict the items' shape
      v = v[0];
    }
  }
  return { found: true, value: v };
}

/** undefined = nothing could be judged (body too large or slow): better silent than a false alarm. */
export async function judge(res: Response | undefined, expect: Expectation): Promise<Verdict | undefined> {
  const verdict: Verdict = { result: 'match', reasons: [], missing: [], extra: [] };
  const fail = (reason: Verdict['reasons'][number]): void => {
    verdict.result = 'mismatch';
    if (!verdict.reasons.includes(reason)) verdict.reasons.push(reason);
  };
  if (res === undefined) {
    fail('network');
    return verdict;
  }
  const statusFits = expect.status === undefined ? res.status >= 200 && res.status < 300 : expect.status.includes(res.status);
  if (!statusFits) fail('status');
  const wantsJson = expect.contentType === 'json' || expect.shape !== undefined;
  const type = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const isJson = type === 'application/json' || type.endsWith('+json');
  if (wantsJson && !isJson && res.status !== 204) fail('content_type');
  if (expect.shape !== undefined && isJson && statusFits) {
    const body = await readJson(res);
    if (body === undefined) return verdict.result === 'mismatch' ? verdict : undefined;
    const value = body.empty ? undefined : body.value;
    for (const [path, want] of Object.entries(expect.shape).slice(0, 50)) {
      const got = at(value, path);
      if (!got.found || (got.value !== undefined && typeOf(got.value) !== want)) {
        fail('shape');
        if (verdict.missing.length < PATHS) verdict.missing.push(clean(path));
      }
    }
    // Keys beside the expected ones are normal; they are only listed when something is wrong (a renamed field shows up here).
    if (verdict.reasons.includes('shape') && typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const known = new Set(Object.keys(expect.shape).map((p) => p.split(/[.[]/)[0]));
      verdict.extra = [...new Set(Object.keys(value).filter((k) => !known.has(k)).map(safeKey))].slice(0, PATHS);
    }
  }
  return verdict;
}
