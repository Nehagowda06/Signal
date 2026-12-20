// P3.5: route counts of the last 24 hours, one group per route with its deployments side by side. A comparison is flagged only
// with enough requests on BOTH sides, and always says how many were measured.
export const COMPARE_MIN = 20;
const GAP = 10; // percentage points

export const DEPLOY_LABEL = { production: 'Production', preview: 'Preview', development: 'Development', unknown: 'Deployment not named' };

export const errorPercent = row => (row.requests === 0 ? 0 : Math.round((row.errors / row.requests) * 100));

export const p95Text = p95 => (!p95 ? '—' : p95.over ? `over ${p95.ms} ms` : `under ${p95.ms} ms`);

export function groupRoutes(items) {
  const groups = new Map();
  for (const row of items) {
    const key = `${row.method} ${row.route}`;
    if (!groups.has(key)) groups.set(key, { key, method: row.method, route: row.route, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].map(group => ({ ...group, note: compare(group.rows) }));
}

/** A sentence when production and preview clearly differ; '' when they do not, or when either side has too few requests. */
export function compare(rows) {
  const production = rows.find(r => r.deployEnv === 'production');
  const preview = rows.find(r => r.deployEnv === 'preview');
  if (!production || !preview || production.requests < COMPARE_MIN || preview.requests < COMPARE_MIN) return '';
  const gap = errorPercent(production) - errorPercent(preview);
  if (Math.abs(gap) < GAP) return '';
  const [worse, better] = gap > 0 ? [production, preview] : [preview, production];
  return `${DEPLOY_LABEL[worse.deployEnv]} fails more often than ${DEPLOY_LABEL[better.deployEnv].toLowerCase()}: ${errorPercent(worse)}% of ${worse.requests} requests against ${errorPercent(better)}% of ${better.requests}.`;
}
