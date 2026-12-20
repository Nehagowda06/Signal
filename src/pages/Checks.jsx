import React, { useState } from 'react';
import { Activity, Globe2, Pause, Play, Plus, RefreshCw } from 'lucide-react';
import ApiRoutes from '../components/console/ApiRoutes';
import ProjectGate from '../components/console/ProjectGate';
import { Empty, ErrorState, Loading } from '../components/console/States';
import { Button, Modal, PageHeading, StatusBadge } from '../components/UI';
import { api } from '../lib/api';
import { ago, formatTime, monitorLabel } from '../lib/format';
import { ASSERTION_OPS, bodyOf, CORS_METHODS, EMPTY_CORS, EMPTY_MONITOR, formOf, opNeedsValue, statusText } from '../lib/monitorForm';
import { usePages } from '../lib/useLoad';
import { useToast } from '../lib/useToast';

const INTERVALS = [[60, '1 min'], [300, '5 min'], [600, '10 min'], [900, '15 min'], [3600, '1 hour']];

const OP_TEXT = { exists: 'is there', absent: 'is not there', eq: 'equals', neq: 'does not equal', contains: 'contains', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', type: 'is of type' };

function MonitorForm({ monitor, onSubmit, onClose }) {
  const [form, setForm] = useState(monitor ? formOf(monitor) : EMPTY_MONITOR);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const many = (monitor?.assertions.length ?? 0) > 1;
  const cors = form.type === 'cors';
  const chooseType = event => setForm(current => (event.target.value === 'cors' ? { ...EMPTY_CORS, ...current, type: 'cors' } : { ...current, type: 'health' }));
  const set = key => event => setForm(current => ({ ...current, [key]: event.target.value }));
  const submit = async event => {
    event.preventDefault();
    setBusy(true); setError('');
    try { await onSubmit(bodyOf(form, many)); }
    catch (cause) {
      // The API gives one answer for every refused address, so the form says what a usable one looks like.
      setError(cause.code === 'invalid_request' ? 'Signal cannot use this. The address must be public http or https (not localhost or a private network). Check the other fields too.' : cause.message);
      setBusy(false);
    }
  };
  return <Modal title={monitor ? 'Edit API monitor' : 'Add an API monitor'} subtitle="A public web address that Signal visits on a schedule." onClose={onClose}>
    <form className="modal-form" onSubmit={submit}>
      {!monitor && <label>What to check<select value={cors ? 'cors' : 'health'} onChange={chooseType}><option value="health">The address answers correctly</option><option value="cors">My website may call this API (CORS)</option></select></label>}
      <label>Monitor name<input required maxLength={80} value={form.name} onChange={set('name')} placeholder="e.g. Billing API"/></label>
      <label>Web address (starts with https://)<input required type="url" maxLength={2048} value={form.url} onChange={set('url')} placeholder="https://yourapp.com"/></label>
      <div className="form-grid-two">
        <label>Interval<select value={form.intervalSeconds} onChange={set('intervalSeconds')}>{INTERVALS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        {!cors && <label>Expected status<input required value={form.expected} onChange={set('expected')} placeholder="200-299"/></label>}
      </div>
      {cors ? <>
        <label>Your website's address (up to 3, separated by commas)<input required maxLength={700} value={form.origins} onChange={set('origins')} placeholder="https://yourapp.com"/></label>
        <div className="form-grid-two">
          <label>Request method<select value={form.method} onChange={set('method')}>{CORS_METHODS.map(m => <option key={m} value={m}>{m}</option>)}</select></label>
          <label>Sends cookies?<select value={form.credentials} onChange={set('credentials')}><option value="no">No</option><option value="yes">Yes</option></select></label>
        </div>
        <label>Request headers your page sends (names only)<input maxLength={700} value={form.headers} onChange={set('headers')} placeholder="authorization, content-type"/></label>
        <div className="form-note">Signal asks the way a browser does from your site's address (first with an OPTIONS request, when a browser would send one) and reads the answer. It is a check from Signal's server: a real browser may differ.</div>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <div className="modal-actions"><Button onClick={onClose}>Cancel</Button><Button variant="blue" type="submit" disabled={busy}>{busy ? 'Saving…' : monitor ? 'Save' : 'Create monitor'}</Button></div>
      </> : <>
      <label>Too slow after (milliseconds, optional)<input type="number" min={1} max={120000} value={form.latency} onChange={set('latency')}/></label>
      {many ? <div className="form-note">This monitor has {monitor.assertions.length} response checks set through the API. Editing here keeps them.</div> : <div className="form-grid-two">
        <label>Field in the answer to check (optional)<input maxLength={200} value={form.path} onChange={set('path')} placeholder="data.status"/></label>
        <label>Condition<select value={form.op} onChange={set('op')}>{ASSERTION_OPS.map(op => <option key={op} value={op}>{OP_TEXT[op]}</option>)}</select></label>
        {opNeedsValue(form.op) && <label>Value<input maxLength={256} value={form.value} onChange={set('value')}/></label>}
      </div>}
      <div className="form-note">Public http(s) endpoints only. Signal sends a plain GET with no headers or credentials.</div>
      {error && <div className="auth-error" role="alert">{error}</div>}
      <div className="modal-actions"><Button onClick={onClose}>Cancel</Button><Button variant="blue" type="submit" disabled={busy}>{busy ? 'Saving…' : monitor ? 'Save' : 'Create monitor'}</Button></div>
      </>}
    </form>
  </Modal>;
}

function History({ projectId, monitor, onClose }) {
  const checks = usePages(cursor => api.listMonitorChecks({ projectId, monitorId: monitor.id, query: { limit: 25, cursor } }), [monitor.id]);
  return <Modal title={`History · ${monitor.name}`} subtitle="Newest first" onClose={onClose}>
    <div className="event-table-scroll"><table className="event-table"><thead><tr><th>RESULT</th><th>TIME</th><th>HTTP</th><th>MS</th><th>DETAIL</th></tr></thead>
      <tbody>{checks.items.map(check => <tr key={check.id}>
        <td><StatusBadge value={check.class === 'pass' ? 'Operational' : check.class === 'fail' ? 'Failed' : 'Not checked'}/></td>
        <td className="mono-cell">{formatTime(check.checkedAt)}</td><td>{check.status ?? '—'}</td><td>{check.ms ?? '—'}</td>
        <td>{check.class === 'internal_error' ? 'Problem on Signal’s side' : check.class === 'blocked_target' ? 'Address not allowed' : check.errorCode || check.assertions.filter(item => !item.ok).map(item => `check ${item.i + 1}: got ${item.actual ?? 'nothing'}`).join(', ') || 'OK'}</td>
      </tr>)}</tbody></table></div>
    {checks.error && <ErrorState error={checks.error} onRetry={checks.reload}/>}
    {checks.loading && <Loading what="history"/>}
    {!checks.loading && !checks.error && checks.items.length === 0 && <Empty title="Not checked yet"/>}
    {checks.next && <div className="modal-actions"><Button onClick={checks.loadMore} disabled={checks.loading}>Load older</Button></div>}
  </Modal>;
}

function Body({ project, env }) {
  const args = { projectId: project.id, env };
  const list = usePages(cursor => api.listMonitors({ ...args, query: { limit: 25, cursor } }), [project.id, env]);
  const [dialog, setDialog] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [toast, notify] = useToast();

  const act = async (monitor, action, done) => {
    setBusyId(monitor.id);
    try { await action(); notify(done); list.reload(); }
    catch (error) { notify(error.message); }
    finally { setBusyId(''); }
  };
  const target = monitor => ({ projectId: project.id, monitorId: monitor.id });
  const save = async body => {
    if (dialog.monitor) await api.updateMonitor({ ...target(dialog.monitor), body });
    else await api.createMonitor({ ...args, body });
    setDialog(null);
    notify('Monitor saved.');
    list.reload();
  };
  const remove = monitor => {
    if (window.confirm(`Delete the monitor "${monitor.name}"?`)) act(monitor, () => api.deleteMonitor(target(monitor)), 'Monitor deleted.');
  };

  return <>
    <PageHeading eyebrow={`MONITORING / ${env.toUpperCase()}`} title="API monitors" subtitle="Signal visits your web addresses on a schedule and tells you when one stops working." actions={<><Button onClick={list.reload}><RefreshCw size={14}/> Refresh</Button><Button variant="blue" onClick={() => setDialog({ kind: 'form' })}><Plus size={14}/> Add monitor</Button></>}/>
    <div className="checks-card-list">{list.items.map(monitor => <article className={`api-check-card ${monitor.enabled ? '' : 'is-paused'}`} key={monitor.id}>
      <div className="api-check-main"><div className="api-check-icon"><Globe2 size={17}/></div><div className="api-check-title"><div><h3>{monitor.name}</h3><StatusBadge value={monitorLabel(monitor)}/></div><p>{monitor.url}</p>{monitor.cors ? <span><span className="method-chip">CORS</span> {monitor.cors.method} from <b>{monitor.cors.origins.join(', ')}</b></span> : <span><span className="method-chip">GET</span> Expected <b>{statusText(monitor.expectedStatus)}</b></span>}</div></div>
      <div className="api-check-stats">
        <div><small>RESPONSE TIME</small><b>{monitor.lastMs === null ? '—' : `${monitor.lastMs} ms`}</b></div>
        <div><small>LAST STATUS</small><b>{monitor.lastStatus ?? monitor.lastErrorCode ?? '—'}</b></div>
        <div><small>FREQUENCY</small><b>{monitor.intervalSeconds >= 60 ? `${Math.round(monitor.intervalSeconds / 60)} min` : `${monitor.intervalSeconds} s`}</b></div>
        <div><small>LAST CHECK</small><b>{monitor.lastCheckedAt ? ago(monitor.lastCheckedAt) : 'not yet'}</b></div>
      </div>
      <div className="api-check-actions">
        <button type="button" className="icon-text-action" disabled={busyId === monitor.id || !monitor.enabled} onClick={() => act(monitor, () => api.runMonitor(target(monitor)), 'Check scheduled. Refresh in a few seconds.')}><RefreshCw size={13}/>Run now</button>
        <button type="button" className="icon-text-action" disabled={busyId === monitor.id} onClick={() => act(monitor, () => api.updateMonitor({ ...target(monitor), body: { enabled: !monitor.enabled } }), monitor.enabled ? 'Paused.' : 'Resumed.')}>{monitor.enabled ? <Pause size={13}/> : <Play size={13}/>} {monitor.enabled ? 'Pause' : 'Resume'}</button>
        <button type="button" className="icon-text-action" onClick={() => setDialog({ kind: 'history', monitor })}>History</button>
        <button type="button" className="icon-text-action" onClick={() => setDialog({ kind: 'form', monitor })}>Edit</button>
        <button type="button" className="icon-text-action" disabled={busyId === monitor.id} onClick={() => remove(monitor)}>Delete</button>
      </div>
    </article>)}</div>
    {list.error && <ErrorState error={list.error} onRetry={list.reload}/>}
    {list.loading && <Loading what="monitors"/>}
    {!list.loading && !list.error && list.items.length === 0 && <Empty title="No monitors yet">Add your app’s web address and Signal will check it for you.</Empty>}
    {list.next && <div className="table-footer"><Button onClick={list.loadMore} disabled={list.loading}>Load more</Button></div>}
    <ApiRoutes projectId={project.id} env={env}/>
    <div className="checks-note"><Activity size={15}/><p><b>Checks are synthetic.</b> Signal requests the URL from its own server and records status, latency and your response checks. It cannot see a private network.</p></div>
    {dialog?.kind === 'form' && <MonitorForm monitor={dialog.monitor} onSubmit={save} onClose={() => setDialog(null)}/>}
    {dialog?.kind === 'history' && <History projectId={project.id} monitor={dialog.monitor} onClose={() => setDialog(null)}/>}
    {toast && <div className="toast-message" role="status">{toast}</div>}
  </>;
}

export default function Checks() {
  return <ProjectGate>{(project, env) => <Body key={`${project.id}:${env}`} project={project} env={env}/>}</ProjectGate>;
}
