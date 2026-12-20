import React from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import ProjectGate from '../components/console/ProjectGate';
import { ErrorState, Loading } from '../components/console/States';
import WebhookDiagnosis from '../components/console/WebhookDiagnosis';
import { Button, PageHeading } from '../components/UI';
import { api } from '../lib/api';
import { ago, outcomeLabel } from '../lib/format';
import { APP_TROUBLES, evidenceFor, RUN_QUERIES, TROUBLES } from '../lib/troubleshooting';
import { useLoad } from '../lib/useLoad';

const ALL = [...TROUBLES, ...APP_TROUBLES];

// Guided problems (P2.8, P3.8, P4.8). Event and subject text came from customer apps: rendered as text only.

async function load(projectId, env) {
  const args = { projectId, env };
  const names = Object.keys(RUN_QUERIES);
  const [incidents, ...pages] = await Promise.all([
    api.listIncidents({ ...args, query: { status: 'active', limit: 100 } }),
    ...names.map(name => api.listDeliveries({ ...args, query: { ...RUN_QUERIES[name], synthetic: 'false', limit: 10 } })),
  ]);
  return { incidents: incidents.items, truncated: Boolean(incidents.nextCursor), runs: Object.fromEntries(names.map((name, index) => [name, pages[index].items])) };
}

function Evidence({ trouble, data, env }) {
  const found = evidenceFor(trouble, data);
  const nothing = found.incidents.length === 0 && found.runs.length === 0;
  return <div className="setup-check-list">
    <div className="setup-check-row"><span><b>What Signal recorded ({env})</b>
      {nothing && <small>Nothing recorded for this. That does not show it works: Signal only sees what your handler reports.</small>}
      {found.incidents.map(incident => <small key={incident.id}>Open incident: <Link to={`/app/incidents?incident=${incident.id}`}>{incident.fix.title}</Link> ({incident.fix.code}) · {incident.subjectKey} · last seen {ago(incident.lastSeenAt)}. It has the explanation and a fix prompt.</small>)}
      {found.more > 0 && <small>{found.more} more in <Link to="/app/incidents">Incidents</Link>.</small>}
      {found.runs.length > 0 && <small>{found.heading} (<Link to="/app/events">all events</Link>):</small>}
      {found.runs.map(run => <small key={run.deliveryId}>{outcomeLabel(run)} · {run.provider} {run.eventType || 'unknown event'} · HTTP {run.httpStatusReturned ?? '—'} · {ago(run.receivedAt)}</small>)}
    </span></div>
  </div>;
}

export function TroubleList({ project, env, data }) {
  return <div className="settings-layout">
    <aside className="settings-anchor">{ALL.map(trouble => <a key={trouble.id} href={`#${trouble.id}`}>{trouble.title}</a>)}</aside>
    <div className="settings-main-column">
      {ALL.map((trouble, index) => <section className="settings-card" id={trouble.id} key={trouble.id}>
        <div className="settings-card-head"><div><h3>{trouble.title}</h3><p>{trouble.symptom}</p></div><span className="settings-card-number">{String(index + 1).padStart(2, '0')}</span></div>
        {data && <Evidence trouble={trouble} data={data} env={env}/>}
        <div className="setup-guidance"><b>What to check</b><ul>{trouble.checks.map(check => <li key={check}>{check}</li>)}</ul></div>
        {trouble.id === 'stripe-webhook' && <WebhookDiagnosis projectId={project.id} env={env}/>}
      </section>)}
    </div>
  </div>;
}

function Body({ project, env }) {
  const evidence = useLoad(() => load(project.id, env), [project.id, env]);
  return <>
    <PageHeading eyebrow={`GUIDES / ${env.toUpperCase()}`} title="Troubleshooting" subtitle="Common problems, what to check, and what Signal has recorded about each." actions={<Button onClick={evidence.reload}><RefreshCw size={14}/> Refresh</Button>}/>
    {evidence.error && <ErrorState error={evidence.error} onRetry={evidence.reload}/>}
    {!evidence.error && !evidence.data && <Loading what="what Signal recorded"/>}
    {evidence.data?.truncated && <p role="status">Only the newest 100 open incidents are matched here.</p>}
    <TroubleList project={project} env={env} data={evidence.data}/>
  </>;
}

export default function Troubleshooting() {
  return <ProjectGate>{(project, env) => <Body key={`${project.id}:${env}`} project={project} env={env}/>}</ProjectGate>;
}
