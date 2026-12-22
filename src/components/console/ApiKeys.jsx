import React, { useState } from 'react';
import { Check, Copy, Plus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, Modal } from '../UI';
import { api } from '../../lib/api';
import { createdByAttempt } from '../../lib/action';
import { copyText } from '../../lib/clipboard';
import { formatTime } from '../../lib/format';
import { useAction } from '../../lib/useAction';
import { usePages } from '../../lib/useLoad';
import { ActionButton, ConfirmDialog, Failure, goneIsDone } from './Dialogs';
import { Empty, ErrorState, Loading } from './States';

const ACTIVE_LIMIT = 2;
export const keysFull = activeCount => activeCount >= ACTIVE_LIMIT;

/** Setup says so before the click: the server would refuse a third key. */
export function KeyLimitNote({ env, activeKeys, justCreated }) {
  if (!keysFull(activeKeys) || justCreated) return null;
  return <div><small role="status">Two {env} keys are already active. Use one you saved, or <Link to="/app/settings#credentials">revoke one in Settings</Link> to create another.</small></div>;
}

/** Name → creating → the secret, shown once. The dialog cannot be closed by accident while it matters. */
function CreateKeyDialog({ project, env, known, onChanged, onClose, notify }) {
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [lost, setLost] = useState(null);
  const [copied, setCopied] = useState(null); // null = not tried, true / false = result
  const action = useAction();
  const scope = { projectId: project.id, env };
  const create = async event => {
    event.preventDefault();
    const label = name.trim();
    await action.run(async () => {
      // A retry first looks for the key an unanswered attempt may have made.
      if (action.failure?.uncertain) {
        const found = createdByAttempt((await api.listApiKeys({ ...scope, query: { limit: 10 } })).items, label, known);
        if (found) { setLost(found); onChanged(); return; }
      }
      try { setSecret((await api.createApiKey({ ...scope, body: { label } })).secret); }
      catch (error) {
        if (error.code === 'limit_reached') throw new Error('Two keys are already active. Revoke one first.', { cause: error });
        throw error;
      } finally { onChanged(); }
    });
  };
  const copy = async () => {
    const ok = await copyText(secret);
    setCopied(ok);
    notify(ok ? 'Key copied.' : 'Copy failed. Click the key to select it, then press Ctrl+C.');
  };
  const revokeLost = () => action.run(async () => { await goneIsDone(() => api.revokeApiKey({ ...scope, keyId: lost.id }))(); onChanged(); onClose(); });

  if (secret) return <Modal title="Copy your new key" subtitle="It is shown only this once.">
    <div className="modal-form">
      <div className="secret-box"><code>{secret}</code><button type="button" className="copy-button" onClick={copy} aria-label="Copy new API key">{copied ? <><Check size={13}/> Copied</> : <><Copy size={13}/> Copy</>}</button></div>
      {copied === false && <p className="dialog-text" role="status">Copy failed. Click the key to select it, then press Ctrl+C.</p>}
      <p className="dialog-text">Put it in your server secrets as SIGNAL_API_KEY. Never put it in website code.</p>
      <div className="modal-actions"><Button variant="blue" onClick={onClose}>I have copied it</Button></div>
    </div>
  </Modal>;

  if (lost) return <Modal title="The key was created, but its secret was lost" onClose={action.busy ? undefined : onClose}>
    <div className="modal-form">
      <p className="dialog-text">The answer never arrived, so the secret of “{lost.label}” cannot be shown. Revoke it, then create a new one.</p>
      <Failure failure={action.failure}/>
      <div className="modal-actions"><Button disabled={action.busy} onClick={onClose}>Keep it</Button><ActionButton busy={action.busy} failure={action.failure} busyLabel="Revoking…" onClick={revokeLost}>Revoke it</ActionButton></div>
    </div>
  </Modal>;

  return <Modal title={`Create a ${env} key`} subtitle="Two keys can be active, so you can rotate without downtime." onClose={action.busy ? undefined : onClose}>
    <form className="modal-form" onSubmit={create}>
      <label>Name<input autoFocus required maxLength={60} value={name} disabled={action.busy} onChange={event => setName(event.target.value)} placeholder="e.g. production server"/></label>
      <Failure failure={action.failure}/>
      <div className="modal-actions"><Button disabled={action.busy} onClick={onClose}>Cancel</Button><ActionButton type="submit" busy={action.busy} failure={action.failure} busyLabel="Creating key…">Create key</ActionButton></div>
    </form>
  </Modal>;
}

export default function ApiKeys({ project, env, notify }) {
  const keys = usePages(cursor => api.listApiKeys({ projectId: project.id, env, query: { limit: 10, cursor } }), [project.id, env]);
  const [creating, setCreating] = useState(null);
  const [revoking, setRevoking] = useState(null);
  const full = keysFull(keys.items.filter(key => !key.revokedAt).length);
  return <section className="settings-card" id="credentials">
    <div className="settings-card-head"><div><h3>{env === 'live' ? 'Live' : 'Test'} API keys</h3><p>Your app uses a key to send reports to Signal. Test and live keys are separate: switch in the top bar.</p></div>
      <Button variant="blue" disabled={full || !keys.loaded} onClick={() => setCreating(new Set(keys.items.map(key => key.id)))}><Plus size={13}/> Create new key</Button></div>
    {full && <p className="card-note">Two keys are active. Revoke one to create another.</p>}
    {keys.items.length > 0 && <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Name</th><th>Key</th><th>Created</th><th>Last used</th><th><span className="sr-only">Actions</span></th></tr></thead>
      <tbody>{keys.items.map(key => <tr key={key.id} className={key.revokedAt ? 'is-off' : ''}>
        <td>{key.label}</td><td><code>{key.prefix}…</code></td><td>{formatTime(key.createdAt)}</td><td>{key.lastUsedAt ? formatTime(key.lastUsedAt) : 'Never'}</td>
        <td>{key.revokedAt ? <span className="status-badge danger"><i/>Revoked</span> : <Button onClick={() => setRevoking(key)}>Revoke</Button>}</td>
      </tr>)}</tbody>
    </table></div>}
    {keys.error ? <ErrorState error={keys.error} onRetry={keys.reload}/> : keys.loading && <Loading what="keys"/>}
    {keys.loaded && !keys.error && keys.items.length === 0 && <Empty title="No keys yet">Create one and add it to your app’s server secrets.</Empty>}
    {keys.next && <Button onClick={keys.loadMore} disabled={keys.loading}>Show older keys</Button>}
    {creating && <CreateKeyDialog project={project} env={env} known={creating} onChanged={keys.reload} onClose={() => setCreating(null)} notify={notify}/>}
    {revoking && <ConfirmDialog title={`Revoke “${revoking.label}”?`} body="Apps using this key stop reporting at once. This cannot be undone." confirmLabel="Revoke key" busyLabel="Revoking…"
      onConfirm={async () => { await goneIsDone(() => api.revokeApiKey({ projectId: project.id, env, keyId: revoking.id }))(); keys.reload(); notify('Key revoked.'); }}
      onClose={() => setRevoking(null)}/>}
  </section>;
}
