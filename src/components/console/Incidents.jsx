import React from 'react';
import { Activity, ArrowUpRight, Check, Clock3 } from 'lucide-react';
import { ago, basisLabel, formatTime, label, RULE_TEXT } from '../../lib/format';
import { Button, StatusBadge } from '../UI';

// Subject and evidence values came from customer apps or monitored URLs: rendered as text only.

const SEVERITY_CLASS = { high: 'critical', medium: 'warning', low: 'low' };

export function IncidentCard({ incident, onOpen, onResolve }) {
  return <article className="incident-card">
    <div className={`incident-severity-line ${SEVERITY_CLASS[incident.severity]}`}/>
    <div className="incident-card-content">
      <div className="incident-card-top"><div className="incident-id-row"><span className={`severity-label ${SEVERITY_CLASS[incident.severity]}`}>{label(incident.severity)}</span><StatusBadge value={label(incident.status)}/></div></div>
      <button type="button" className="incident-title-button" onClick={onOpen}>{incident.fix.title}<ArrowUpRight size={14}/></button>
      <p>{incident.subjectKey}</p>
      <div className="incident-card-meta">
        <span><Clock3 size={12}/>First seen {ago(incident.firstSeenAt)}</span>
        <span><Activity size={12}/>Last seen {ago(incident.lastSeenAt)}</span>
        <span>Happened <b>{incident.occurrenceCount}</b> {incident.occurrenceCount === 1 ? 'time' : 'times'}</span>
        <span className="incident-source"><b>{basisLabel(incident.basis)}</b></span>
      </div>
    </div>
    <div className="incident-card-actions">
      <Button onClick={onOpen}>How to fix</Button>
      {incident.status !== 'resolved' ? <Button variant="blue" onClick={onResolve}><Check size={13}/> Resolve</Button> : <span className="resolved-mark"><Check size={13}/> Resolved</span>}
    </div>
  </article>;
}

/**
 * What happened, then the quickest way out (the fix prompt, passed as children), then causes and manual steps. Codes and ids sit
 * under "Technical details". What was observed is evidence; causes are guesses and say so (I11).
 */
export function IncidentGuide({ incident, children }) {
  const { guide, links = [] } = incident;
  return <>
    <div className="incident-detail-status"><StatusBadge value={label(incident.severity)}/><StatusBadge value={label(incident.status)}/><span><Clock3 size={12}/>Last seen {formatTime(incident.lastSeenAt)}</span></div>
    <p className="incident-detail-description"><b>{RULE_TEXT[incident.kind] ?? 'What happened.'}</b> {guide.observed}</p>
    {children}
    {guide.causes.length > 0 && <div className="setup-guidance"><b>Why this may happen (not confirmed)</b><ul>{guide.causes.map((cause, index) => <li key={index}>{cause}</li>)}</ul></div>}
    <div className="setup-guidance"><b>Or fix it yourself</b><ul>{guide.steps.map((step, index) => <li key={index}>{step}</li>)}</ul></div>
    <details className="setup-guidance"><summary>Technical details</summary>
      <div className="incident-detail-grid">
        <div><small>PROBLEM CODE</small><b>{guide.code}</b></div>
        <div><small>SUBJECT</small><b>{incident.subjectKey}</b></div>
        <div><small>TIMES SEEN</small><b>{incident.occurrenceCount}</b></div>
        {guide.evidence.map(item => <div key={item.key}><small>{item.label.toUpperCase()}</small><b>{item.value}</b></div>)}
      </div>
      {links.length > 0 && <div className="incident-detail-timeline"><h4>RECENT EVIDENCE</h4>{links.slice(0, 10).map((link, index) => <div key={index}><i className="timeline-marker blue"/><span><b>{link.provider}</b><small>{link.eventId || link.deliveryId || 'monitor check'}</small></span><time>{formatTime(link.createdAt)}</time></div>)}</div>}
    </details>
  </>;
}
