import React from 'react';
import { Activity, ArrowUpRight, Check, Clock3 } from 'lucide-react';
import { ago, formatTime, label } from '../../lib/format';
import { Button, StatusBadge } from '../UI';

// Subject and evidence values came from customer apps or monitored URLs: rendered as text only.

const SEVERITY_CLASS = { high: 'critical', medium: 'warning', low: 'low' };

export function IncidentCard({ incident, onOpen, onResolve }) {
  return <article className="incident-card">
    <div className={`incident-severity-line ${SEVERITY_CLASS[incident.severity]}`}/>
    <div className="incident-card-content">
      <div className="incident-card-top"><div className="incident-id-row"><span>{incident.fix.code}</span><span className={`severity-label ${SEVERITY_CLASS[incident.severity]}`}>{label(incident.severity)}</span><StatusBadge value={label(incident.status)}/></div></div>
      <button type="button" className="incident-title-button" onClick={onOpen}>{incident.fix.title}<ArrowUpRight size={14}/></button>
      <p>{incident.subjectKey}</p>
      <div className="incident-card-meta">
        <span><Clock3 size={12}/>First seen {ago(incident.firstSeenAt)}</span>
        <span><Activity size={12}/>Last seen {ago(incident.lastSeenAt)}</span>
        <span><b>{incident.occurrenceCount}</b> occurrences</span>
        <span className="incident-source">BASIS <b>{label(incident.basis)}</b></span>
      </div>
    </div>
    <div className="incident-card-actions">
      <Button onClick={onOpen}>Inspect</Button>
      {incident.status !== 'resolved' ? <Button variant="blue" onClick={onResolve}><Check size={13}/> Resolve</Button> : <span className="resolved-mark"><Check size={13}/> Resolved</span>}
    </div>
  </article>;
}

/** The plain-English explanation. What was observed is evidence; causes are hypotheses and say so (I11). */
export function IncidentGuide({ incident }) {
  const { guide } = incident;
  return <>
    <div className="incident-detail-status"><StatusBadge value={label(incident.severity)}/><StatusBadge value={label(incident.status)}/><span><Clock3 size={12}/>Last seen {formatTime(incident.lastSeenAt)}</span></div>
    <p className="incident-detail-description"><b>Evidence:</b> {guide.observed}</p>
    <div className="incident-detail-grid">
      <div><small>SUBJECT</small><b>{incident.subjectKey}</b></div>
      <div><small>OCCURRENCES</small><b>{incident.occurrenceCount}</b></div>
      {guide.evidence.map(item => <div key={item.key}><small>{item.label.toUpperCase()}</small><b>{item.value}</b></div>)}
    </div>
    {guide.causes.length > 0 && <div className="setup-guidance"><b>Possible causes (hypotheses, not confirmed)</b><ul>{guide.causes.map((cause, index) => <li key={index}>{cause}</li>)}</ul></div>}
    <div className="setup-guidance"><b>What to do</b><ul>{guide.steps.map((step, index) => <li key={index}>{step}</li>)}</ul></div>
  </>;
}
