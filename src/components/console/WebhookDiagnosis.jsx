import React, { useState } from 'react';
import { api } from '../../lib/api';
import { CONFIDENCE_WORD, observedValue, probeLine, probeUrlError } from '../../lib/diagnosisForm';
import { useLoad } from '../../lib/useLoad';
import { ErrorState, Loading } from './States';

/**
 * "Webhook not triggering" card (P2.6). Opens on demand; the answer is computed by the server on every load.
 * Everything shown is either Evidence (what Signal counted) or a Hypothesis (a ranked guess with one next action).
 * Stored text (the probe URL) is rendered as text only.
 */
function Answer({ projectId, env }) {
  const diagnosis = useLoad(() => api.getDiagnosis({ projectId, env }), [projectId, env]);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const args = { projectId, env };

  if (diagnosis.error) return <ErrorState error={diagnosis.error} onRetry={diagnosis.reload}/>;
  if (!diagnosis.data) return <Loading what="the diagnosis"/>;
  const d = diagnosis.data;

  const act = async (work, done) => {
    setBusy(true);
    setMessage('');
    try { await work(); setMessage(done); diagnosis.reload(); return true; }
    catch (error) { setMessage(error.message); return false; }
    finally { setBusy(false); }
  };
  const save = () => {
    const problem = probeUrlError(url);
    if (problem) { setMessage(problem); return; }
    act(() => api.putDiagnosisProbe({ ...args, body: { url: url.trim() } }), 'Saved. The check runs within a minute or so: press Refresh.').then(saved => { if (saved) setUrl(''); });
  };

  return <div className="setup-check-list" aria-live="polite">
    <p><b>{d.summary}</b></p>
    <div className="setup-check-row"><span><b>What Signal saw</b>
      {d.observed.map(item => <small key={item.label}>{item.label}: {observedValue(item.value)}</small>)}
    </span></div>
    {d.hypotheses.length > 0 && <>
      <p>Possible explanations, best fit first. These are guesses from the data above, not findings.</p>
      {d.hypotheses.map(h => <div className="setup-check-row" key={h.id}>
        <span><b>{h.rank}. {h.title}</b>
          <small>{CONFIDENCE_WORD[h.confidence]} · Hypothesis</small>
          {h.evidence.map((line, index) => <small key={index}>Seen: {line}</small>)}
          <small>Next: {h.nextAction}</small>
        </span>
      </div>)}
    </>}
    {d.notes.length > 0 && <div className="setup-check-row"><span>{d.notes.map((note, index) => <small key={index}>{note}</small>)}</span></div>}
    <div className="setup-check-row"><span><b>Endpoint check</b>
      <small>{d.probe.configured ? `${d.probe.url} · ${probeLine(d.probe)}` : 'Not set up. It sends one GET to your webhook URL and tells a missing, protected, crashing or unreachable address apart from a provider that sends nothing.'}</small>
      <label className="setup-field"><span>{d.probe.configured ? 'Change the webhook URL' : 'Webhook URL'}</span>
        <input value={url} maxLength={2048} placeholder="e.g. https://your-project.supabase.co/functions/v1/stripe-webhook" onChange={event => setUrl(event.target.value)}/></label>
      <span>
        <button className="button button-secondary" disabled={busy} onClick={save}>{d.probe.configured ? 'Save URL' : 'Add check'}</button>
        {d.probe.configured && <> <button className="button button-secondary" disabled={busy} onClick={() => act(() => api.runDiagnosisProbe(args), 'Scheduled. Press Refresh in a minute.')}>Check again</button>
          {' '}<button className="button button-secondary" disabled={busy} onClick={() => act(() => api.deleteDiagnosisProbe(args), 'Removed.')}>Remove</button></>}
        {' '}<button className="button button-secondary" disabled={busy} onClick={diagnosis.reload}>Refresh</button>
      </span>
      {message && <small role="status">{message}</small>}
    </span></div>
    <div className="setup-check-row"><span>{d.cannotKnow.map((line, index) => <small key={index}>Cannot tell: {line}</small>)}</span></div>
  </div>;
}

export default function WebhookDiagnosis({ projectId, env }) {
  const [open, setOpen] = useState(false);
  return <div className="setup-troubleshoot"><b>Webhooks not arriving?</b>
    <p>Signal can look at what it has received, and optionally at your webhook URL, and list the likeliest causes.</p>
    {!open && <button className="button button-secondary" onClick={() => setOpen(true)}>Find out why</button>}
    {open && <Answer key={env} projectId={projectId} env={env}/>}
  </div>;
}
