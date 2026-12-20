// P4.3: the STRUCTURE of a JSON answer: key names and value types, never a value. Keys that look like data (ids, emails,
// long tokens used as map keys) become `*`. Web-standard only; nothing here throws.

export type ShapeFamily = 'error_key' | 'message_key' | 'json_other' | 'html' | 'empty' | 'non_json';
export interface Shape {
  family: ShapeFamily;
  keys: string;
}

const MAX_KEYS = 1024;
const MAX_BODY = 65_536;
const READ_BUDGET_MS = 100;
const DEPTH = 3;
const PER_OBJECT = 40;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
export const safeKey = (k: string): string => (NAME_RE.test(k) && !/\d{4}/.test(k) ? k : '*');
const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function walk(v: unknown, path: string, depth: number, out: Set<string>): void {
  if (out.size >= 200) return;
  if (Array.isArray(v)) {
    if (v.length === 0 || depth >= DEPTH) out.add(`${path}[]:array`);
    else walk(v[0], `${path}[]`, depth + 1, out);
  } else if (typeof v === 'object' && v !== null && depth < DEPTH) {
    const names = Object.keys(v).slice(0, PER_OBJECT);
    if (names.length === 0) out.add(`${path}:object`);
    for (const k of names) walk((v as Record<string, unknown>)[k], path === '' ? safeKey(k) : `${path}.${safeKey(k)}`, depth + 1, out);
  } else out.add(`${path}:${typeOf(v)}`);
}

export function shapeOfJson(value: unknown): Shape {
  const out = new Set<string>();
  walk(value, '', 0, out);
  let keys = '';
  for (const entry of [...out].sort()) {
    if (keys.length + entry.length + 1 > MAX_KEYS) break;
    keys += keys === '' ? entry : `,${entry}`;
  }
  const obj = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  const family = obj !== undefined && 'error' in obj ? 'error_key' : obj !== undefined && 'message' in obj ? 'message_key' : 'json_other';
  return { family, keys };
}

/** By content type alone, when the body must not or need not be read. undefined = it is JSON and has to be looked at. */
export function shapeByType(contentType: string | null | undefined, status: number): Shape | undefined {
  if (status === 204 || status === 304) return { family: 'empty', keys: '' };
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (type === 'application/json' || type.endsWith('+json')) return undefined;
  if (type === 'text/html') return { family: 'html', keys: '' };
  return { family: type === '' ? 'empty' : 'non_json', keys: '' };
}

/**
 * Shape of a fetch Response, read from a CLONE so the caller's body stays untouched. Bounded in size and time: a large,
 * slow or streaming body gives no shape (undefined), never a delay beyond the budget and never an error.
 */
export async function shapeOfResponse(res: Response): Promise<Shape | undefined> {
  try {
    const byType = shapeByType(res.headers.get('content-type'), res.status);
    if (byType !== undefined) return byType;
    const read = await readJson(res);
    return read === undefined ? undefined : read.empty ? { family: 'empty', keys: '' } : shapeOfJson(read.value);
  } catch {
    return undefined;
  }
}

/** The parsed JSON body, read from a clone within the size and time budget. undefined = could not be judged. */
export async function readJson(res: Response): Promise<{ empty: true } | { empty: false; value: unknown } | undefined> {
  try {
    if (res.bodyUsed || Number(res.headers.get('content-length') ?? 0) > MAX_BODY) return undefined;
    const reader = res.clone().body?.getReader();
    if (reader === undefined) return { empty: true };
    const chunks: Uint8Array[] = [];
    let size = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => { resolve('late'); }, READ_BUDGET_MS); });
    try {
      for (;;) {
        const next = await Promise.race([reader.read(), late]);
        if (next === 'late') return undefined;
        if (next.done) break;
        size += next.value.byteLength;
        if (size > MAX_BODY) return undefined;
        chunks.push(next.value);
      }
    } finally {
      clearTimeout(timer);
      void reader.cancel().catch(() => undefined); // releases our branch only
    }
    if (size === 0) return { empty: true };
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.byteLength; }
    return { empty: false, value: JSON.parse(new TextDecoder().decode(all)) as unknown };
  } catch {
    return undefined; // not valid JSON or not readable: nothing is claimed
  }
}
