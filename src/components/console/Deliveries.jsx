import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { ago, formatTime, label, outcomeLabel } from '../../lib/format';
import { StatusBadge } from '../UI';

// Handler runs. Every string below came from a customer app: rendered as text by React, never as markup.

export function DeliveryTable({ items, selectedId, onSelect }) {
  return <table className="event-table">
    <thead><tr><th>STATUS</th><th>EVENT / SOURCE</th><th>RECEIVED</th><th>HTTP</th><th>DURATION</th><th></th></tr></thead>
    <tbody>{items.map(item => <tr key={item.deliveryId} onClick={() => onSelect(item.deliveryId)} className={selectedId === item.deliveryId ? 'selected' : ''}>
      <td><StatusBadge value={outcomeLabel(item)}/></td>
      <td><div className="event-source-cell"><span><b>{item.eventType || 'Unknown event'}</b><small>{item.eventId || item.deliveryId} · {item.provider}{item.flags.synthetic ? ' · test event' : ''}</small></span></div></td>
      <td className="mono-cell">{formatTime(item.receivedAt)}</td>
      <td>{item.httpStatusReturned ?? '—'}</td>
      <td>{item.durationMs === null ? '—' : `${item.durationMs} ms`}</td>
      <td><button type="button" className="row-open" aria-label="Inspect event"><ArrowUpRight size={13}/></button></td>
    </tr>)}</tbody>
  </table>;
}

function TimelineStep({ ok, title, detail }) {
  return <div className="inspect-step"><i className={ok ? 'step-green' : 'step-red'}>{ok ? <Check size={10}/> : '!'}</i><div><b>{title}</b><small>{detail}</small></div></div>;
}

const FLAG_TEXT = {
  conflict: 'Conflicting data was reported for this run.',
  envMismatch: 'The provider event mode does not match this key’s environment.',
  clockSuspect: 'The app clock looks wrong; server time is used.',
  synthetic: 'This is a test event.',
};

export function DeliveryDetail({ detail }) {
  const finished = detail.outcome !== null;
  return <>
    <div className="inspector-event-title"><div className="inspector-provider"><div><b>{detail.eventType || 'Unknown event'}</b><small>{detail.eventId || detail.deliveryId}</small></div></div><StatusBadge value={outcomeLabel(detail)}/></div>
    <div className="inspector-metrics">
      <div><small>HTTP</small><b className={detail.httpStatusReturned >= 400 ? 'text-danger' : ''}>{detail.httpStatusReturned ?? '—'}</b></div>
      <div><small>DURATION</small><b>{detail.durationMs ?? '—'} <i>ms</i></b></div>
      <div><small>PROVIDER</small><b>{detail.provider}</b></div>
    </div>
    <div className="inspector-section"><div className="inspector-label">PROCESSING TIMELINE</div><div className="inspect-timeline">
      <TimelineStep ok title="Received" detail={`${formatTime(detail.receivedAt)} (${ago(detail.receivedAt)})`}/>
      <TimelineStep ok={detail.signature === 'valid'} title={`Signature ${label(detail.signature).toLowerCase()}`} detail={detail.rejectReason || 'As reported by your app'}/>
      {(detail.steps ?? []).map((step, index) => <TimelineStep key={index} ok={step.ok} title={step.name} detail={[step.ms === null ? null : `${step.ms} ms`, step.rows === undefined ? null : `${step.rows} rows`, step.code].filter(Boolean).join(' · ') || (step.ok ? 'Succeeded' : 'Failed')}/>)}
      {detail.calls.map(call => <TimelineStep key={`call-${call.seq}`} ok={call.outcome === 'ok'} title={`${call.method} ${call.host}`} detail={`${call.status ?? 'no response'} · ${call.ms} ms · ${call.timeoutSet ? 'timeout set' : 'no timeout set'} · ${call.outcome}`}/>)}
      <TimelineStep ok={detail.outcome === 'processed' || detail.outcome === 'skipped_duplicate'} title={finished ? `Handler: ${label(detail.outcome).toLowerCase()}` : 'No finish reported yet'} detail={detail.errorMessage || detail.errorCode || detail.errorClass || (finished ? 'No error reported' : 'Still running, crashed, or the report was lost')}/>
    </div></div>
    {Object.entries(FLAG_TEXT).some(([key]) => detail.flags[key]) && <div className="inspector-section"><div className="inspector-label">FLAGS</div>
      {Object.entries(FLAG_TEXT).filter(([key]) => detail.flags[key]).map(([key, text]) => <p key={key}>{text}</p>)}
    </div>}
    {detail.relatedDeliveries.length > 0 && <div className="inspector-section"><div className="inspector-label">OTHER RUNS OF THIS EVENT</div>
      {detail.relatedDeliveries.map(item => <p key={item.deliveryId}>{outcomeLabel(item)} · {formatTime(item.receivedAt)}</p>)}
    </div>}
  </>;
}
