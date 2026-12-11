import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight, Check, ChevronDown, Clock3, Copy, Filter, RefreshCw, Search, X } from 'lucide-react';
import { events as seedEvents } from '../lib/data';
import { dataSource } from '../lib/dataSource';
import { Button, PageHeading, ProviderMark, StatusBadge } from '../components/UI';

export default function Events() {
  const [rows, setRows] = useState(dataSource.config.USE_MOCK_DATA ? seedEvents.map(e => ({ ...e })) : []);
  const [activeFilter, setActiveFilter] = useState('All events');
  const [providerFilter, setProviderFilter] = useState('All sources');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(dataSource.config.USE_MOCK_DATA ? seedEvents[0] || null : null);
  const [tab, setTab] = useState('Request');
  const [toast, setToast] = useState('');
  const [replaying, setReplaying] = useState(false);
  const [metrics, setMetrics] = useState(null);
  useEffect(() => { let active = true; Promise.all([dataSource.getEvents(), dataSource.getOverview()]).then(([items, overview]) => { if (active) { if (items) { setRows(items); setSelected(items[0] || null); } setMetrics(overview || null); } }).catch(() => {}); return () => { active = false; }; }, []);
  const filters = ['All events', 'Failed', 'Processed', 'Duplicate'];
  const filtered = useMemo(() => rows.filter(ev => (activeFilter === 'All events' || ev.status === activeFilter) && (providerFilter === 'All sources' || ev.provider === providerFilter) && `${ev.id} ${ev.type} ${ev.provider} ${ev.endpoint}`.toLowerCase().includes(search.toLowerCase())), [rows, activeFilter, providerFilter, search]);
  const notify = message => { setToast(message); window.setTimeout(() => setToast(''), 2600); };
  const exportCsv = () => {
    const header = ['id','provider','type','status','code','time','duration_ms','endpoint'];
    const csv = [header.join(','), ...filtered.map(row => header.map(k => JSON.stringify(row[k] ?? '')).join(','))].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const a = document.createElement('a'); a.href = url; a.download = 'signal-events.csv'; a.click(); URL.revokeObjectURL(url);
    notify('Event export prepared');
  };
  const replay = async () => {
    if (!selected) return;
    setReplaying(true);
    try { await dataSource.replayEvent(selected.id); setRows(prev => prev.map(e => e.id === selected.id ? { ...e, status: 'Queued', attempt: e.attempt + 1 } : e)); setSelected(prev => ({ ...prev, status: 'Queued', attempt: prev.attempt + 1 })); notify(`Replay queued for ${selected.id}`); }
    catch { notify('Could not queue replay'); }
    finally { setReplaying(false); }
  };
  return <>
    <PageHeading eyebrow="EVENT LOG / PRODUCTION" title="Webhook events" subtitle="Inspect application-reported outcomes across every connected provider." actions={<Button onClick={exportCsv}><ArrowDownToLine size={14}/> Export CSV</Button>}/>
    <div className="event-kpis"><div><small>EVENTS TODAY</small><b>{metrics ? metrics.eventsReceived.toLocaleString() : '—'}</b><span className="kpi-positive">{metrics ? `↗ ${metrics.eventsChange}` : 'Waiting for data'}</span></div><div><small>SUCCESS RATE</small><b>{metrics?.successRate || '—'}</b><span className="kpi-positive">{metrics ? `↗ ${metrics.successChange}` : 'Not connected'}</span></div><div><small>FAILED</small><b>{metrics?.failedHandlers ?? '—'}</b><span className="kpi-negative">{metrics ? `${metrics.newFailures} new in last hour` : 'Not connected'}</span></div><div><small>AVG. PROCESSING</small><b>{metrics?.avgProcessingMs ?? '—'} <i>ms</i></b><span className="kpi-subtle">across handlers</span></div></div>
    <div className="event-workspace">
      <section className="events-list-panel">
        <div className="event-volume-strip"><div className="event-volume-head"><span>EVENT ACTIVITY</span><b>LAST 24 HOURS</b></div><div className="event-volume-bars">{Array.from({ length: 72 }, (_, i) => <i key={i} style={{ height: `${10 + ((i * 19 + i * i * 7) % 68)}%` }} className={i === 45 || i === 46 ? 'event-volume-fail' : ''}/>)}</div><div className="event-volume-scale"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>NOW</span></div></div>
        <div className="event-toolbar"><div className="event-tabs">{filters.map(f => <button key={f} onClick={() => setActiveFilter(f)} className={activeFilter === f ? 'active' : ''}>{f}<small>{f === 'All events' ? rows.length : rows.filter(e => e.status === f).length}</small></button>)}</div><div className="event-filter-row"><label className="search-input"><Search size={14}/><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search events, IDs, routes..."/><kbd>/</kbd></label><label className="select-filter"><Filter size={13}/><select value={providerFilter} onChange={e => setProviderFilter(e.target.value)}><option>All sources</option><option>Stripe</option><option>Supabase</option><option>Resend</option><option>GitHub</option></select><ChevronDown size={12}/></label><button className="filter-icon-button" onClick={() => {setSearch(''); setProviderFilter('All sources'); setActiveFilter('All events');}} title="Reset filters"><RefreshCw size={14}/></button></div></div>
        <div className="event-table-scroll"><table className="event-table"><thead><tr><th>STATUS</th><th>EVENT / SOURCE</th><th>TIME</th><th>ATTEMPTS</th><th>DURATION</th><th></th></tr></thead><tbody>{filtered.map(ev=><tr key={ev.id} onClick={() => {setSelected(ev); setTab('Request');}} className={selected?.id === ev.id ? 'selected' : ''}><td><StatusBadge value={ev.status}/></td><td><div className="event-source-cell"><ProviderMark name={ev.provider} size="sm"/><span><b>{ev.type}</b><small>{ev.id} · {ev.provider}</small></span></div></td><td className="mono-cell">{ev.time}</td><td>{ev.attempt}</td><td>{ev.duration} ms</td><td><button className="row-open" aria-label="Inspect event"><ArrowUpRight size={13}/></button></td></tr>)}</tbody></table>{filtered.length === 0 && <div className="empty-state"><Search size={22}/><b>No events found</b><span>Try another filter or search term.</span></div>}</div>
        <div className="table-footer"><span>Showing <b>{filtered.length}</b> of <b>{rows.length}</b> events</span><div><button disabled>←</button><button className="current-page">1</button><button disabled>→</button></div></div>
      </section>
      {selected && <aside className="event-inspector">
        <div className="inspector-header"><div><span className="inspector-eyebrow">EVENT DETAILS</span><h3>Inspect event</h3></div><button onClick={() => setSelected(null)} className="inspector-close"><X size={16}/></button></div>
        <div className="inspector-event-title"><div className="inspector-provider"><ProviderMark name={selected.provider}/><div><b>{selected.type}</b><small>{selected.id}</small></div></div><StatusBadge value={selected.status}/></div>
        <div className="inspector-metrics"><div><small>HTTP</small><b className={selected.code >= 400 ? 'text-danger' : ''}>{selected.code}</b></div><div><small>DURATION</small><b>{selected.duration} <i>ms</i></b></div><div><small>ATTEMPTS</small><b>{selected.attempt}</b></div></div>
        <div className="inspector-section"><div className="inspector-label">PROCESSING TIMELINE</div><div className="inspect-timeline"><div className="inspect-step"><i className="step-green"><Check size={10}/></i><div><b>Webhook received</b><small>{selected.time}.101 · {selected.endpoint}</small></div></div><div className="inspect-step"><i className="step-green"><Check size={10}/></i><div><b>Signature result reported</b><small>{selected.signature} · application telemetry</small></div></div><div className="inspect-step"><i className={selected.status === 'Failed' ? 'step-red' : 'step-green'}>{selected.status === 'Failed' ? '!' : <Check size={10}/>}</i><div><b>Handler {selected.status === 'Failed' ? 'failed' : selected.status === 'Queued' ? 'queued for replay' : 'completed'}</b><small>{selected.detail}</small></div></div></div></div>
        <div className="inspector-section"><div className="inspector-label inspector-tab-row"><span>REQUEST DATA</span><div><button className={tab === 'Request' ? 'active' : ''} onClick={() => setTab('Request')}>Request</button><button className={tab === 'Response' ? 'active' : ''} onClick={() => setTab('Response')}>Response</button></div></div><div className="inspector-code-head"><span>{tab === 'Request' ? 'application/json' : 'application/http'}</span><button onClick={() => {navigator.clipboard?.writeText(tab === 'Request' ? JSON.stringify({ id: selected.id, type: selected.type, provider: selected.provider, endpoint: selected.endpoint }, null, 2) : selected.response); notify('Copied to clipboard');}}><Copy size={12}/> Copy</button></div><pre className="inspector-code">{tab === 'Request' ? JSON.stringify({ id: selected.id, type: selected.type, provider: selected.provider, endpoint: selected.endpoint, signature: selected.signature, environment: selected.env, request_id: selected.requestId }, null, 2) : `HTTP/1.1 ${selected.response}\nX-Request-ID: ${selected.requestId}\nX-Processing-Time: ${selected.duration}ms\n\n${selected.detail}`}</pre></div>
        <div className="inspector-footer"><span><Clock3 size={12}/> {selected.ago}</span><Button variant="blue" onClick={replay} disabled={replaying || selected.status === 'Processed'}><RefreshCw size={13} className={replaying ? 'spin' : ''}/> {replaying ? 'Queueing…' : 'Replay event'}</Button></div>
      </aside>}
    </div>
    {toast && <div className="toast-message">{toast}</div>}
  </>;
}
