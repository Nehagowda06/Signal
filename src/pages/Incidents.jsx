import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Check, RefreshCw, X } from 'lucide-react';
import { FixPrompt } from '../components/console/FixPrompt';
import { IncidentCard, IncidentGuide } from '../components/console/Incidents';
import ProjectGate from '../components/console/ProjectGate';
import { Empty, ErrorState, Loading } from '../components/console/States';
import { Button, PageHeading } from '../components/UI';
import { api } from '../lib/api';
import { formatTime } from '../lib/format';
import { useLoad, usePages } from '../lib/useLoad';
import { useToast } from '../lib/useToast';

const TABS = [['Open', 'active'], ['Resolved', 'resolved'], ['All', undefined]];

function Detail({ projectId, incidentId, onClose, onChange }) {
  const incident = useLoad(() => api.getIncident({ projectId, incidentId }), [projectId, incidentId]);
  const act = async action => {
    await onChange(action, incidentId);
    incident.reload();
  };
  const data = incident.data;
  return <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
    <section className="incident-detail-modal" role="dialog" aria-modal="true" aria-label="Incident">
      <header><div><span className="inspector-eyebrow">{data ? `INCIDENT / ${data.guide.code}` : 'INCIDENT'}</span><h2>{data?.guide.title ?? 'Incident'}</h2></div><button type="button" className="close-button" onClick={onClose} aria-label="Close"><X size={18}/></button></header>
      {incident.error && <ErrorState error={incident.error} onRetry={incident.reload}/>}
      {!incident.error && !data && <Loading what="the incident"/>}
      {data && <>
        <IncidentGuide incident={data}/>
        {data.links.length > 0 && <div className="incident-detail-timeline"><h4>RECENT EVIDENCE</h4>{data.links.slice(0, 10).map((link, index) => <div key={index}><i className="timeline-marker blue"/><span><b>{link.provider}</b><small>{link.eventId || link.deliveryId || 'monitor check'}</small></span><time>{formatTime(link.createdAt)}</time></div>)}</div>}
        <FixPrompt loadPrompt={builder => api.getFixPrompt({ projectId, incidentId, query: { builder } })}/>
        <footer>
          <Button onClick={onClose}>Close</Button>
          {data.status === 'open' && <Button onClick={() => act('acknowledge')}>Acknowledge</Button>}
          {data.status !== 'resolved' && <Button variant="blue" onClick={() => act('resolve')}><Check size={13}/> Mark resolved</Button>}
        </footer>
      </>}
    </section>
  </div>;
}

function Body({ project, env }) {
  const [tab, setTab] = useState(0);
  const [params, setParams] = useSearchParams();
  const [toast, notify] = useToast();
  const selected = params.get('incident');
  const list = usePages(cursor => api.listIncidents({ projectId: project.id, env, query: { status: TABS[tab][1], limit: 25, cursor } }), [project.id, env, tab]);
  const select = id => setParams(id ? { incident: id } : {});
  const change = async (action, incidentId) => {
    try {
      const call = action === 'resolve' ? api.resolveIncident : api.acknowledgeIncident;
      await call({ projectId: project.id, incidentId });
      notify(action === 'resolve' ? 'Marked resolved.' : 'Acknowledged.');
      list.reload();
    } catch (error) { notify(error.message); }
  };

  return <>
    <PageHeading eyebrow={`RELIABILITY / ${env.toUpperCase()}`} title="Incidents" subtitle="Failures grouped into problems you can investigate and resolve." actions={<Button onClick={list.reload}><RefreshCw size={14}/> Refresh</Button>}/>
    <div className="incidents-section-head"><div className="incident-tabs">{TABS.map(([name], index) => <button type="button" key={name} onClick={() => setTab(index)} className={tab === index ? 'active' : ''}>{name}</button>)}</div></div>
    <div className="incident-list">{list.items.map(incident => <IncidentCard key={incident.id} incident={incident} onOpen={() => select(incident.id)} onResolve={() => change('resolve', incident.id)}/>)}</div>
    {list.error && <ErrorState error={list.error} onRetry={list.reload}/>}
    {list.loading && <Loading what="incidents"/>}
    {!list.loading && !list.error && list.items.length === 0 && <Empty title="Nothing to see here">No incidents in this view.</Empty>}
    {list.next && <div className="table-footer"><Button onClick={list.loadMore} disabled={list.loading}>Load older</Button></div>}
    {selected && <Detail projectId={project.id} incidentId={selected} onClose={() => select(null)} onChange={change}/>}
    {toast && <div className="toast-message" role="status">{toast}</div>}
  </>;
}

export default function Incidents() {
  return <ProjectGate>{(project, env) => <Body key={`${project.id}:${env}`} project={project} env={env}/>}</ProjectGate>;
}
