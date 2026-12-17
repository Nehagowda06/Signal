import React, { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ChevronDown, Filter, RefreshCw, Search, X } from 'lucide-react';
import { DeliveryDetail, DeliveryTable } from '../components/console/Deliveries';
import { FixPrompt } from '../components/console/FixPrompt';
import ProjectGate from '../components/console/ProjectGate';
import { Empty, ErrorState, Loading } from '../components/console/States';
import { Button, PageHeading } from '../components/UI';
import { api } from '../lib/api';
import { useLoad, usePages } from '../lib/useLoad';

const TABS = [
  ['All events', {}], ['Failed', { outcome: 'failed' }], ['Processed', { outcome: 'processed' }],
  ['Duplicate', { outcome: 'skipped_duplicate' }], ['Never finished', { outcome: 'in_progress' }], ['Failed security check', { signature: 'invalid' }],
];
const FLAGS = [['', 'Any flag'], ['synthetic', 'Test events'], ['conflict', 'Reports that disagree'], ['envMismatch', 'Test/live mix-up']];

/** Plain-English hint and fix prompt of the incident this run belongs to. */
function Hint({ projectId, incidentId }) {
  const incident = useLoad(() => api.getIncident({ projectId, incidentId }), [projectId, incidentId]);
  if (incident.error) return <ErrorState error={incident.error} onRetry={incident.reload}/>;
  if (!incident.data) return <Loading what="the explanation"/>;
  const { guide } = incident.data;
  return <div className="inspector-section">
    <div className="inspector-label">WHAT THIS MEANS</div>
    <p><b>{guide.title}</b></p>
    <p>{guide.observed}</p>
    <Link to={`/app/incidents?incident=${incidentId}`}>Open the incident</Link>
    <FixPrompt loadPrompt={builder => api.getFixPrompt({ projectId, incidentId, query: { builder } })}/>
  </div>;
}

function Inspector({ project, env, deliveryId, onClose }) {
  const detail = useLoad(() => api.getDelivery({ projectId: project.id, env, deliveryId }), [project.id, env, deliveryId]);
  return <aside className="event-inspector">
    <div className="inspector-header"><div><span className="inspector-eyebrow">EVENT DETAILS</span><h3>Inspect event</h3></div><button type="button" onClick={onClose} className="inspector-close" aria-label="Close details"><X size={16}/></button></div>
    {detail.error && <ErrorState error={detail.error} onRetry={detail.reload}/>}
    {!detail.error && !detail.data && <Loading what="the event"/>}
    {detail.data && <>
      <DeliveryDetail detail={detail.data}/>
      {detail.data.incidents[0] && <Hint projectId={project.id} incidentId={detail.data.incidents[0].id}/>}
    </>}
  </aside>;
}

function Body({ project, env }) {
  const [tab, setTab] = useState(0);
  const [provider, setProvider] = useState('');
  const [typed, setTyped] = useState('');
  const [eventType, setEventType] = useState('');
  const [flag, setFlag] = useState('');
  const [params] = useSearchParams();
  const location = useLocation();
  const [selected, setSelected] = useState(() => params.get('delivery'));
  // The top-bar search links here with ?delivery=<id>; the key makes picking the same event again work.
  const query = { ...TABS[tab][1], provider, eventType, ...(flag ? { [flag]: true } : {}), limit: 25 };
  const list = usePages(cursor => api.listDeliveries({ projectId: project.id, env, query: { ...query, cursor } }), [project.id, env, tab, provider, eventType, flag]);
  useEffect(() => { const id = params.get('delivery'); if (id) setSelected(id); }, [location.key]);
  const filtered = tab !== 0 || provider || eventType || flag;
  const reset = () => { setTab(0); setProvider(''); setTyped(''); setEventType(''); setFlag(''); };

  return <>
    <PageHeading eyebrow={`EVENT LOG / ${env.toUpperCase()}`} title="Webhook events" subtitle="Every webhook your app told Signal about, newest first." actions={<Button onClick={list.reload}><RefreshCw size={14}/> Refresh</Button>}/>
    <div className="event-workspace">
      <section className="events-list-panel">
        <div className="event-toolbar">
          <div className="event-tabs">{TABS.map(([name], index) => <button type="button" key={name} onClick={() => setTab(index)} className={tab === index ? 'active' : ''}>{name}</button>)}</div>
          <div className="event-filter-row">
            <form className="search-input" onSubmit={event => { event.preventDefault(); setEventType(typed.trim()); }}><Search size={14}/><input value={typed} maxLength={100} onChange={event => setTyped(event.target.value)} placeholder="Exact event type, then Enter" aria-label="Event type"/></form>
            <label className="select-filter"><Filter size={13}/><select value={provider} onChange={event => setProvider(event.target.value)} aria-label="Provider"><option value="">All sources</option><option value="stripe">Stripe</option><option value="resend">Resend</option><option value="github">GitHub</option></select><ChevronDown size={12}/></label>
            <label className="select-filter"><select value={flag} onChange={event => setFlag(event.target.value)} aria-label="Flag">{FLAGS.map(([value, name]) => <option key={name} value={value}>{name}</option>)}</select><ChevronDown size={12}/></label>
            <button type="button" className="filter-icon-button" onClick={reset} title="Reset filters" aria-label="Reset filters"><X size={14}/></button>
          </div>
        </div>
        <div className="event-table-scroll">
          <DeliveryTable items={list.items} selectedId={selected} onSelect={setSelected}/>
          {list.error && <ErrorState error={list.error} onRetry={list.reload}/>}
          {list.loading && <Loading what="events"/>}
          {!list.loading && !list.error && list.items.length === 0 && (filtered
            ? <Empty title="No events match these filters"/>
            : <Empty title="No events yet"><Link to={`/app/projects/${project.id}/setup`}>Finish setup</Link> to start receiving them.</Empty>)}
        </div>
        <div className="table-footer"><span>Showing <b>{list.items.length}</b> events</span>{list.next && <Button onClick={list.loadMore} disabled={list.loading}>Load older</Button>}</div>
      </section>
      {selected && <Inspector project={project} env={env} deliveryId={selected} onClose={() => setSelected(null)}/>}
    </div>
  </>;
}

export default function Events() {
  return <ProjectGate>{(project, env) => <Body key={`${project.id}:${env}`} project={project} env={env}/>}</ProjectGate>;
}
