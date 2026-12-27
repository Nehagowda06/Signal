import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button, Modal } from '../UI';
import { api } from '../../lib/api';
import { ADDED, hasConfirmedRecipient, NO_CONFIRMED, RESENT, SPAM_HINT, TEST_QUEUED } from '../../lib/alertMessages';
import { useAction } from '../../lib/useAction';
import { usePages } from '../../lib/useLoad';
import { ActionButton, ConfirmDialog, Failure, goneIsDone, Spinner } from './Dialogs';
import { Empty, ErrorState, Loading } from './States';

const status = item => item.suppressed ? ['danger', 'Blocked (bounced)'] : item.status === 'verified' ? ['success', 'Confirmed'] : item.status === 'muted' ? ['warning', 'Muted'] : ['warning', 'Waiting for confirmation'];

function AddDialog({ project, onAdded, onClose }) {
  const [email, setEmail] = useState('');
  const action = useAction();
  const add = async event => {
    event.preventDefault();
    if (await action.run(() => api.addAlertRecipient({ projectId: project.id, body: { email: email.trim() } }))) onAdded();
  };
  return <Modal title="Add an alert recipient" subtitle="We send a confirmation email first. It may land in spam." onClose={action.busy ? undefined : onClose}>
    <form className="modal-form" onSubmit={add}>
      <label>Email address<input autoFocus type="email" required maxLength={254} value={email} disabled={action.busy} onChange={event => setEmail(event.target.value)} placeholder="alerts@yourcompany.com"/></label>
      <Failure failure={action.failure}/>
      {action.failure?.uncertain && <p className="dialog-text">It may have been added anyway: close this and check the list.</p>}
      <div className="modal-actions"><Button disabled={action.busy} onClick={onClose}>Cancel</Button><ActionButton type="submit" busy={action.busy} failure={action.failure} busyLabel="Adding…">Add recipient</ActionButton></div>
    </form>
  </Modal>;
}

/** A row button that waits for its own request and reports a failure in the popup. */
function RowButton({ busyLabel, onRun, notify, disabled, children }) {
  const action = useAction();
  const [failed, setFailed] = useState(false);
  const run = async () => {
    let text = '';
    const ok = await action.run(async () => { try { await onRun(); } catch (error) { text = error.message; throw error; } });
    setFailed(!ok);
    if (!ok) notify(text || 'That did not work. Try again.');
  };
  return <Button disabled={action.busy || disabled} onClick={run}>{action.busy ? <><Spinner/> {busyLabel}</> : failed ? 'Try again' : children}</Button>;
}

export default function AlertRecipients({ project, env, notify }) {
  const list = usePages(cursor => api.listAlertRecipients({ projectId: project.id, query: { limit: 25, cursor } }), [project.id]);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(null);
  const sendTest = async () => {
    if (!hasConfirmedRecipient(list.items)) { notify(NO_CONFIRMED); return; }
    await api.sendTestAlert({ projectId: project.id, env });
    notify(TEST_QUEUED);
  };
  return <section className="settings-card" id="notifications">
    <div className="settings-card-head"><div><h3>Alert emails</h3><p>Each address confirms by email before anything is sent to it.</p></div>
      <div className="card-actions"><RowButton busyLabel="Sending…" onRun={sendTest} notify={notify} disabled={!list.loaded}>Send a test alert</RowButton><Button variant="blue" onClick={() => setAdding(true)}><Plus size={13}/> Add recipient</Button></div></div>
    <p className="card-note">{SPAM_HINT}</p>
    {list.items.length > 0 && <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Email</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{list.items.map(item => { const [kind, text] = status(item); return <tr key={item.id}>
        <td>{item.email}</td><td><span className={`status-badge ${kind}`}><i/>{text}</span></td>
        <td><div className="card-actions">
          {item.status === 'pending' && <RowButton busyLabel="Sending…" notify={notify} onRun={async () => { await api.resendAlertVerification({ projectId: project.id, recipientId: item.id }); notify(RESENT); list.reload(); }}>Resend</RowButton>}
          <Button onClick={() => setRemoving(item)}>Remove</Button>
        </div></td>
      </tr>; })}</tbody>
    </table></div>}
    {list.error ? <ErrorState error={list.error} onRetry={list.reload}/> : list.loading && <Loading what="recipients"/>}
    {list.loaded && !list.error && list.items.length === 0 && <Empty title="No recipients yet">Alerts are not sent until one address is confirmed.</Empty>}
    {list.next && <Button onClick={list.loadMore} disabled={list.loading}>Show more</Button>}
    {adding && <AddDialog project={project} onClose={() => { setAdding(false); list.reload(); }} onAdded={() => { setAdding(false); list.reload(); notify(ADDED); }}/>}
    {removing && <ConfirmDialog title="Remove this recipient?" body={`${removing.email} stops receiving alerts.`} confirmLabel="Remove" busyLabel="Removing…"
      onConfirm={async () => { await goneIsDone(() => api.removeAlertRecipient({ projectId: project.id, recipientId: removing.id }))(); list.reload(); notify('Recipient removed.'); }}
      onClose={() => setRemoving(null)}/>}
  </section>;
}
