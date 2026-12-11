import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Clock3, Globe2, MoreHorizontal, Plus, RefreshCw, Webhook, Zap } from 'lucide-react';
import { events as previewEvents, checks as previewChecks, overviewMetrics as previewMetrics } from '../lib/data';
import { useProjects } from '../context/AppContext';
import { dataSource } from '../lib/dataSource';
import { Button, PageHeading, ProviderMark, SectionLabel, StatusBadge } from '../components/UI';

function VolumeChart({ data }) {
  const max = Math.max(...data, 1);
  return <div className="volume-chart-wrap"><div className="volume-y"><span>{max}</span><span>{Math.round(max*2/3)}</span><span>{Math.round(max/3)}</span><span>00</span></div><div className="volume-chart">{data.map((v, i) => <div key={i} className="volume-col"><span style={{ height: `${v / max * 100}%` }} className={i === 32 || i === 33 ? 'volume-bar failed-bar' : 'volume-bar'}/></div>)}</div><div className="volume-x"><span>00:00</span><span>04:00</span><span>08:00</span><span>12:00</span><span>16:00</span><span>NOW</span></div></div>;
}

function SignalFlow({ projectName }) {
  return <div className="overview-flow"><div className="overview-flow-node"><ProviderMark name="Stripe"/><span><b>Stripe</b><small>Source</small></span></div><div className="overview-flow-line"><i/><i/><i/></div><div className="overview-flow-node flow-signal"><span className="flow-signal-mark">S</span><span><b>Signal</b><small>Observe</small></span></div><div className="overview-flow-line"><i/><i/><i/></div><div className="overview-flow-node"><span className="app-node-icon">⌘</span><span><b>{projectName || 'Your application'}</b><small>Destination</small></span></div></div>;
}

export default function Overview() {
  const { activeProject } = useProjects();
  const [eventRows, setEventRows] = useState(dataSource.config.USE_MOCK_DATA ? previewEvents : []);
  const [checkRows, setCheckRows] = useState(dataSource.config.USE_MOCK_DATA ? previewChecks : []);
  const [metrics, setMetrics] = useState(dataSource.config.USE_MOCK_DATA ? previewMetrics : { eventsReceived: 0, eventsChange: '—', successRate: '—', successChange: '—', failedHandlers: 0, newFailures: 0, avgProcessingMs: 0, totalEvents: 0, degradedChecks: 0, lastIngested: '—', volume: [] });
  useEffect(() => { let active = true; Promise.all([dataSource.getEvents(), dataSource.getChecks(), dataSource.getOverview()]).then(([eventData, checkData, overviewData]) => { if (active) { if (eventData) setEventRows(eventData); if (checkData) setCheckRows(checkData); if (overviewData) setMetrics(overviewData); } }).catch(() => {}); return () => { active = false; }; }, []);
  const healthy = checkRows.filter(c => c.status === 'Operational').length;
  return <>
    <PageHeading eyebrow={activeProject ? `PROJECT / ${activeProject.id}` : "PROJECT / OVERVIEW"} title={activeProject ? `${activeProject.name} overview` : "Project overview"} subtitle="A view of your webhook processing and API health." actions={<><Button onClick={() => window.location.href='/app/integrations'}><Plus size={14}/> Add integration</Button><Button variant="blue" onClick={() => window.location.href='/app/events'}>View event log <ArrowRight size={14}/></Button></>}/>
    <div className="overview-live-row"><span><i className="pulse-green"/> LIVE COLLECTION</span><span>LAST INGESTED {metrics.lastIngested || '—'}</span><span className="live-row-right">REGION <b>US EAST 1</b></span></div>
    <section className="metric-grid">
      <article className="metric-card"><div className="metric-head"><span>EVENTS RECEIVED</span><Webhook size={15}/></div><strong>{metrics.eventsReceived.toLocaleString('en-US')}</strong><div className="metric-foot"><span className="metric-up">↗ {metrics.eventsChange}</span><small>vs. previous 24h</small><div className="metric-spark spark-blue">{[30,48,40,59,45,66,53,76,60,82,70,90].map((v,i)=><i key={i} style={{height:`${v}%`}}/>)}</div></div></article>
      <article className="metric-card"><div className="metric-head"><span>PROCESSED SUCCESSFULLY</span><Zap size={15}/></div><strong>{metrics.successRate.replace('%','')}<span className="metric-unit">%</span></strong><div className="metric-foot"><span className="metric-up">↗ {metrics.successChange}</span><small>vs. previous 24h</small><div className="metric-spark spark-green">{[35,50,48,65,60,73,57,76,66,82,72,90].map((v,i)=><i key={i} style={{height:`${v}%`}}/>)}</div></div></article>
      <article className="metric-card"><div className="metric-head"><span>FAILED HANDLERS</span><RefreshCw size={15}/></div><strong>{metrics.failedHandlers}</strong><div className="metric-foot"><span className="metric-down">↗ {metrics.newFailures} new</span><small>in the last hour</small><div className="metric-spark spark-red">{[70,48,64,30,55,42,77,45,67,28,52,74].map((v,i)=><i key={i} style={{height:`${v}%`}}/>)}</div></div></article>
      <article className="metric-card"><div className="metric-head"><span>API CHECKS HEALTHY</span><Globe2 size={15}/></div><strong>{healthy}<span className="metric-unit">/ {checkRows.length}</span></strong><div className="metric-foot"><span className="metric-neutral">{metrics.degradedChecks} degraded</span><small>across all regions</small><div className="health-dots"><i/><i/><i/><i className="dot-warn"/></div></div></article>
    </section>

    <section className="overview-grid-top">
      <article className="panel-card volume-panel"><div className="panel-heading"><div><SectionLabel meta="LAST 24 HOURS">EVENT VOLUME</SectionLabel><h3>Requests over time</h3></div><button className="range-select">Last 24 hours <span>⌄</span></button></div><div className="chart-legend"><span><i className="legend-blue"/> Successful</span><span><i className="legend-red"/> Failed</span><span>{metrics.totalEvents.toLocaleString('en-US')} total</span></div><VolumeChart data={metrics.volume || []}/></article>
      <article className="panel-card flow-panel"><div className="panel-heading"><div><SectionLabel>ACTIVE CONNECTION</SectionLabel><h3>Event path</h3></div><button className="quiet-icon"><MoreHorizontal size={17}/></button></div><SignalFlow projectName={activeProject?.name}/><div className="flow-panel-footer"><span><i className="pulse-green"/> 3 sources connected</span><Link to="/app/integrations">Manage connections <ArrowUpRight size={12}/></Link></div></article>
    </section>

    <section className="overview-grid-bottom">
      <article className="panel-card recent-panel"><div className="panel-heading"><div><SectionLabel meta="LATEST ACTIVITY">Recent webhook events</SectionLabel><h3>What just happened</h3></div><Link to="/app/events" className="panel-link">View all <ArrowRight size={13}/></Link></div><div className="recent-list">{eventRows.slice(0,5).map(ev=><div className="recent-row" key={ev.id}><ProviderMark name={ev.provider} size="sm"/><div className="recent-event-name"><b>{ev.type}</b><small>{ev.id} · {ev.ago}</small></div><StatusBadge value={ev.status}/><span className="recent-duration">{ev.duration} ms</span></div>)}</div></article>
      <article className="panel-card checks-panel"><div className="panel-heading"><div><SectionLabel meta="SCHEDULED MONITORS">API health</SectionLabel><h3>Endpoint checks</h3></div><Link to="/app/checks" className="panel-link">Manage <ArrowRight size={13}/></Link></div><div className="checks-list">{checkRows.slice(0,4).map(ch=><div className="check-row" key={ch.id}><div className="check-row-icon"><Globe2 size={14}/></div><div className="check-row-name"><b>{ch.name}</b><small>{ch.url.replace('https://','')}</small></div><StatusBadge value={ch.status}/><span className="check-latency">{ch.latency} ms</span></div>)}</div><div className="checks-panel-foot"><Clock3 size={13}/> Checks run automatically every 1–5 minutes.</div></article>
    </section>
  </>;
}
