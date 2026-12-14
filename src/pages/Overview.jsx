import React from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Clock3, Globe2, RefreshCw, Webhook, Zap } from 'lucide-react';
import ProjectGate from '../components/console/ProjectGate';
import { Empty, ErrorState, Loading } from '../components/console/States';
import { PageHeading, SectionLabel, StatusBadge } from '../components/UI';
import { api } from '../lib/api';
import { ago, label, monitorLabel, outcomeLabel, successRate } from '../lib/format';
import { useLoad } from '../lib/useLoad';

function Metric({ title, icon: Icon, value, foot }) {
  return <article className="metric-card"><div className="metric-head"><span>{title}</span><Icon size={15}/></div><strong>{value}</strong><div className="metric-foot"><small>{foot}</small></div></article>;
}

function Panel({ meta, title, heading, to, link, state, empty, children }) {
  return <article className="panel-card recent-panel">
    <div className="panel-heading"><div><SectionLabel meta={meta}>{title}</SectionLabel><h3>{heading}</h3></div><Link to={to} className="panel-link">{link} <ArrowRight size={13}/></Link></div>
    {state.error ? <ErrorState error={state.error} onRetry={state.reload}/>
      : !state.data ? <Loading/>
        : state.data.items.length === 0 ? <Empty title={empty}/>
          : <div className="recent-list">{state.data.items.map(children)}</div>}
  </article>;
}

/** One sentence before any numbers. It only says what Signal received: silence is not proof that things work. */
function Verdict({ overview, projectId }) {
  const open = overview.openIncidents.total;
  const [title, text, to, link] = open > 0
    ? [`${open} ${open === 1 ? 'problem needs' : 'problems need'} your attention.`, 'Each one explains what happened and how to fix it.', '/app/incidents', 'See how to fix']
    : overview.last7d.total === 0
      ? ['No webhooks received in the last 7 days.', 'If you have not connected your app yet, start with setup.', `/app/projects/${projectId}/setup`, 'Open setup']
      : ['No open problems.', 'This covers only what your app has reported to Signal.', '/app/events', 'See recent events'];
  return <div className="checks-note" role="status"><AlertTriangle size={15}/><p><b>{title}</b> {text} <Link to={to}>{link}</Link></p></div>;
}

function Body({ project, env }) {
  const args = { projectId: project.id, env };
  const deps = [project.id, env];
  const overview = useLoad(() => api.getOverview(args), deps);
  const recent = useLoad(() => api.listDeliveries({ ...args, query: { limit: 5 } }), deps);
  const monitors = useLoad(() => api.listMonitors({ ...args, query: { limit: 5 } }), deps);
  const incidents = useLoad(() => api.listIncidents({ ...args, query: { status: 'active', limit: 5 } }), deps);
  const refresh = () => { overview.reload(); recent.reload(); monitors.reload(); incidents.reload(); };
  const day = overview.data?.last24h;
  const down = overview.data?.monitors.down.length ?? 0;

  return <>
    <PageHeading eyebrow={`PROJECT / ${env.toUpperCase()}`} title={`${project.name} overview`} subtitle="Is your app doing its job? Here is what it reported." actions={<><button type="button" className="button button-secondary" onClick={refresh}><RefreshCw size={14}/> Refresh</button><Link className="button button-blue" to={`/app/projects/${project.id}/setup`}>Setup <ArrowRight size={14}/></Link></>}/>
    {overview.error && <ErrorState error={overview.error} onRetry={overview.reload}/>}
    {!overview.error && !overview.data && <Loading what="overview"/>}
    {overview.data && <>
      <div className="overview-live-row"><span><i className="pulse-green"/> {env.toUpperCase()} ENVIRONMENT</span><span>LAST EVENT {ago(recent.data?.items[0]?.receivedAt ?? null)}</span></div>
      <Verdict overview={overview.data} projectId={project.id}/>
      <section className="metric-grid">
        <Metric title="EVENTS · 24H" icon={Webhook} value={day.total} foot={`${overview.data.last7d.total} in 7 days`}/>
        <Metric title="NO ERRORS · 24H" icon={Zap} value={successRate(day)} foot={`${day.processed} processed, ${day.duplicate} duplicates handled`}/>
        <Metric title="FAILED · 24H" icon={RefreshCw} value={day.failed} foot={`${day.rejected} failed security checks, ${day.inProgress} unfinished`}/>
        <Metric title="OPEN INCIDENTS" icon={AlertTriangle} value={overview.data.openIncidents.total} foot={`${overview.data.openIncidents.bySeverity.high} high · ${down} monitors down`}/>
      </section>
    </>}
    <section className="overview-grid-bottom">
      <Panel meta="LATEST ACTIVITY" title="Webhook events" heading="What just happened" to="/app/events" link="View all" state={recent} empty="No events yet">
        {item => <div className="recent-row" key={item.deliveryId}><div className="recent-event-name"><b>{item.eventType || 'Unknown event'}</b><small>{item.provider} · {ago(item.receivedAt)}</small></div><StatusBadge value={outcomeLabel(item)}/><span className="recent-duration">{item.durationMs === null ? '—' : `${item.durationMs} ms`}</span></div>}
      </Panel>
      <Panel meta="NEEDS ATTENTION" title="Incidents" heading="Open problems" to="/app/incidents" link="Investigate" state={incidents} empty="No open incidents">
        {item => <div className="recent-row" key={item.id}><div className="recent-event-name"><b>{item.fix.title}</b><small>{item.subjectKey} · {ago(item.lastSeenAt)}</small></div><StatusBadge value={label(item.severity)}/></div>}
      </Panel>
      <Panel meta="SCHEDULED MONITORS" title="API health" heading="Endpoint checks" to="/app/checks" link="Manage" state={monitors} empty="No monitors yet">
        {item => <div className="check-row" key={item.id}><div className="check-row-icon"><Globe2 size={14}/></div><div className="check-row-name"><b>{item.name}</b><small>{item.url}</small></div><StatusBadge value={monitorLabel(item)}/><span className="check-latency">{item.lastMs === null ? '—' : `${item.lastMs} ms`}</span></div>}
      </Panel>
    </section>
    <div className="checks-panel-foot"><Clock3 size={13}/> Times are measured when Signal received the report.</div>
  </>;
}

export default function Overview() {
  return <ProjectGate>{(project, env) => <Body project={project} env={env}/>}</ProjectGate>;
}
