// Form ↔ API shape of a monitor. The server validates everything again; this only turns text into the right types.

export const EMPTY_MONITOR = { name: '', url: '', intervalSeconds: '300', expected: '200-299', latency: '', path: '', op: 'exists', value: '' };
export const EMPTY_CORS = { origins: '', method: 'GET', headers: 'authorization, content-type', credentials: 'no' };
export const CORS_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const words = text => String(text).split(/[\s,]+/).filter(Boolean);
export const ASSERTION_OPS = ['exists', 'absent', 'eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'type'];
const WITHOUT_VALUE = ['exists', 'absent'];
export const opNeedsValue = op => !WITHOUT_VALUE.includes(op);

/** "200-299, 301" → [[200,299], 301]. */
export function parseStatuses(text) {
  return String(text).split(',').map(part => part.trim()).filter(Boolean).map(part => {
    const range = /^(\d{3})\s*-\s*(\d{3})$/.exec(part);
    if (range) return [Number(range[1]), Number(range[2])];
    if (/^\d{3}$/.test(part)) return Number(part);
    throw new Error('Expected status: use codes like 200 or ranges like 200-299.');
  });
}

export const statusText = ranges => ranges.map(range => (range.from === range.to ? `${range.from}` : `${range.from}-${range.to}`)).join(', ');

/** `true`, `false`, `null` and numbers become JSON values; anything else stays text. */
function literal(text) {
  if (text === 'true' || text === 'false') return text === 'true';
  if (text === 'null') return null;
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
}

export function formOf(monitor) {
  const [first] = monitor.assertions;
  const cors = monitor.cors;
  return {
    ...(cors ? { type: 'cors', origins: cors.origins.join(', '), method: cors.method, headers: cors.headers.join(', '), credentials: cors.credentials ? 'yes' : 'no' } : {}),
    name: monitor.name, url: monitor.url, intervalSeconds: String(monitor.intervalSeconds), expected: statusText(monitor.expectedStatus),
    latency: monitor.latencyThresholdMs === null ? '' : String(monitor.latencyThresholdMs),
    path: first?.path ?? '', op: first?.op ?? 'exists', value: first?.value === undefined ? '' : String(first.value),
  };
}

/** `keepAssertions`: the form edits one assertion; a monitor with several (set through the API) keeps them. */
export function bodyOf(form, keepAssertions) {
  if (form.type === 'cors') {
    return {
      name: form.name.trim(), url: form.url.trim(), intervalSeconds: Number(form.intervalSeconds),
      // A trailing slash is the usual slip: a browser never sends one.
      cors: { origins: words(form.origins).map(o => o.replace(/\/+$/, '')), method: form.method, headers: words(form.headers), credentials: form.credentials === 'yes' },
    };
  }
  const path = form.path.trim();
  const assertion = { path, op: form.op, ...(opNeedsValue(form.op) ? { value: form.op === 'type' ? form.value.trim() : literal(form.value.trim()) } : {}) };
  return {
    name: form.name.trim(),
    url: form.url.trim(),
    intervalSeconds: Number(form.intervalSeconds),
    expectedStatus: parseStatuses(form.expected),
    latencyThresholdMs: form.latency === '' ? null : Number(form.latency),
    ...(keepAssertions ? {} : { assertions: path ? [assertion] : [] }),
  };
}
