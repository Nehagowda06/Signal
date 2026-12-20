import React from 'react';
import { ErrorState, Loading } from './States';
import { api } from '../../lib/api';
import { DEPLOY_LABEL, errorPercent, groupRoutes, p95Text } from '../../lib/routeCompare';
import { useLoad } from '../../lib/useLoad';

/** Routes the app itself reported (monitor.route / express / fastify), last 24 hours. Route names are stored text: shown as text. */
export default function ApiRoutes({ projectId, env }) {
  const routes = useLoad(() => api.listRoutes({ projectId, env }), [projectId, env]);
  const groups = groupRoutes(routes.data?.items ?? []);
  return <section className="settings-card">
    <div className="settings-card-head"><div><h3>API routes</h3><p>What your app reported in the last 24 hours. Times are upper bounds: 95 of 100 requests finished faster.</p></div></div>
    {groups.length > 0 && <div className="event-table-scroll"><table className="event-table route-table">
      <thead><tr><th>ROUTE</th><th>WHERE</th><th>REQUESTS</th><th>ERRORS</th><th>REFUSED</th><th>UNFINISHED</th><th>TIME (95%)</th></tr></thead>
      <tbody>{groups.flatMap(group => group.rows.map((row, index) => <tr key={`${group.key} ${row.deployEnv}`}>
        <td className="mono-cell">{index === 0 ? group.key : ''}{index === 0 && group.note && <div className="form-note">{group.note}</div>}</td>
        <td>{DEPLOY_LABEL[row.deployEnv]}</td><td>{row.requests}</td><td>{row.errors === 0 ? '0' : `${row.errors} (${errorPercent(row)}%)`}</td>
        <td>{row.refused}</td><td>{row.unfinished}</td><td>{p95Text(row.p95)}</td>
      </tr>))}</tbody>
    </table></div>}
    {routes.error && <ErrorState error={routes.error} onRetry={routes.reload}/>}
    {routes.loading && <Loading what="routes"/>}
    {!routes.loading && !routes.error && groups.length === 0 && <div className="form-note">No routes reported yet. Wrap a route with monitor.route(), or add monitor.express() or monitor.fastify() to your server.</div>}
  </section>;
}
