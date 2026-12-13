import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Circle, Clipboard, Download, KeyRound, ShieldCheck, Terminal } from 'lucide-react';
import { Eyebrow } from '../components/UI';
import BrandLogo from '../components/BrandLogo';
import BuilderGuide from '../components/console/BuilderGuide';
import { ErrorState, Loading } from '../components/console/States';
import WebhookDiagnosis from '../components/console/WebhookDiagnosis';
import { BUILDERS } from '../components/console/FixPrompt';
import { supportedWorkflows } from '../config/marketingIntegrations';
import { useProjects } from '../context/AppContext';
import { api } from '../lib/api';
import { config } from '../lib/config';
import { formatTime } from '../lib/format';
import { CHECK_SNIPPET, installPrompt, RESEND_SNIPPET, SNIPPETS } from '../lib/snippets';
import { useLoad } from '../lib/useLoad';
import { useToast } from '../lib/useToast';

const steps = [
  { id: 'connect', label: 'Connect stack', hint: 'Tell us what built your app' },
  { id: 'install', label: 'Install monitoring', hint: 'SDK file, key and snippet' },
  { id: 'verify', label: 'Verify connection', hint: 'Confirm data reaches Signal' },
  { id: 'readiness', label: 'Readiness', hint: 'What your data shows so far' },
];
const POLL_MS = 3000;
const MAX_POLLS = 40;
const LOGO = { supabase: 'supabase', vercel: 'vercel', custom: 'github' };
const NOTES = {
  supabase: ['Turn off gateway JWT checks for provider webhooks (verify_jwt = false) and verify the provider signature in the function.', 'Verify Stripe signatures on the raw body with the async method.', 'Treat a database { error } or a zero-row write as a failure.', 'Keep the service-role key in Supabase secrets only.'],
  vercel: ['Set variables for Production and Preview separately, then redeploy.', 'Read req.text() before parsing a Stripe webhook body.', 'Anything named NEXT_PUBLIC_ ships to the browser: never use that prefix for secrets.'],
  custom: ['Register raw-body parsing for webhook routes before express.json().', 'GitHub does not redeliver failed hooks automatically: keep delivery ids.', 'Give every outbound call a timeout.'],
};

function Status({ done, title, detail }) {
  return <div className="setup-check-row"><span className={`setup-check-status ${done ? 'pass' : 'unknown'}`}>{done ? <CheckCircle2 size={15}/> : <Circle size={15}/>}</span><span><b>{title}</b><small>{detail}</small></span><em className={done ? 'pass' : 'unknown'}>{done ? 'DONE' : 'WAITING'}</em></div>;
}

const TONE = { pass: 'pass', fail: 'unknown', unknown: 'unknown' };
const WORD = { pass: 'PASS', fail: 'NEEDS WORK', unknown: 'UNKNOWN' };

/** Recomputes on open. Unknown is shown as unknown, never as done. */
function Readiness({ projectId, env }) {
  const run = useLoad(() => api.runReadiness({ projectId, env }), [projectId, env]);
  if (run.error) return <ErrorState error={run.error} onRetry={run.reload}/>;
  if (!run.data) return <Loading what="readiness"/>;
  const { summary, checks } = run.data;
  return <>
    <p>{summary.pass} passed, {summary.fail} to fix, {summary.unknown} unknown. Unknown means there is not enough data to say.</p>
    <div className="setup-check-list">{checks.map(check => <div className="setup-check-row" key={check.id}>
      <span className={`setup-check-status ${TONE[check.status]}`}>{check.status === 'pass' ? <CheckCircle2 size={15}/> : <Circle size={15}/>}</span>
      <span><b>{check.title}</b>
        {check.observed && <small>{check.observed}</small>}
        {check.evidence.length > 0 && <small>{check.evidence.map(item => `${item.label}: ${item.key.startsWith('last_') ? formatTime(item.value) : item.value}`).join(' · ')}</small>}
        {check.causes.length > 0 && <small>Possible causes: {check.causes.join(' ')}</small>}
        {check.steps.map(item => <small key={item}>Next: {item}</small>)}
        <small>Cannot tell: {check.cannotKnow}</small>
      </span>
      <em className={TONE[check.status]}>{WORD[check.status]}</em>
    </div>)}</div>
    <button className="button button-secondary" onClick={run.reload}>Run checks again</button>
  </>;
}

export default function Setup() {
  const { projectId } = useParams();
  const project = useLoad(() => api.getProject({ projectId }), [projectId]);
  const { selectProject } = useProjects();
  useEffect(() => { if (project.data) selectProject(project.data.id); }, [project.data?.id]);

  if (project.error) return <div className="setup-missing"><ErrorState error={project.error} onRetry={project.reload}/><Link to="/app/projects">Back to projects</Link></div>;
  if (!project.data) return <Loading what="your project"/>;
  return <SetupFlow project={project.data}/>;
}

function SetupFlow({ project }) {
  const navigate = useNavigate();
  const { environment, setEnvironment } = useProjects();
  const workflow = supportedWorkflows.find(item => item.id === project.workflow);
  const [step, setStep] = useState(0);
  const [builder, setBuilder] = useState('lovable');
  const [label, setLabel] = useState('setup');
  const [secret, setSecret] = useState(null);
  const [busy, setBusy] = useState(false);
  const [polls, setPolls] = useState(0);
  const [toast, notify] = useToast();
  const args = { projectId: project.id, env: environment };
  const status = useLoad(() => api.getSetupStatus(args), [project.id, environment, step]);
  const snippet = SNIPPETS[project.workflow] ?? SNIPPETS.custom;
  const received = Boolean(status.data?.firstTestEventAt || status.data?.firstEventAt);

  useEffect(() => { setSecret(null); setPolls(0); }, [environment]);
  // Bounded polling while the verify step is open.
  useEffect(() => {
    if (step !== 2 || received || polls >= MAX_POLLS) return undefined;
    const timer = setTimeout(() => { setPolls(count => count + 1); status.reload(); }, POLL_MS);
    return () => clearTimeout(timer);
  }, [step, received, polls]);

  const copy = async (text, what) => {
    const copied = await navigator.clipboard.writeText(text).then(() => true, () => false);
    notify(copied ? `${what} copied.` : 'Clipboard unavailable. Select the text and copy it.');
  };
  const createKey = async () => {
    setBusy(true);
    try {
      const created = await api.createApiKey({ ...args, body: { label: label.trim() || 'setup' } });
      setSecret(created.secret);
      status.reload();
    } catch (error) { notify(error.message); }
    finally { setBusy(false); }
  };

  return <div className="setup-page">
    <div className="setup-topline"><Link to="/app/projects" className="back-link"><ArrowLeft size={14}/> Projects</Link><span>PROJECT SETUP <i/> {workflow?.number || '03'}</span></div>
    <div className="setup-project-head"><div><Eyebrow>CONNECT YOUR APPLICATION</Eyebrow><h1>{project.name}<span> / Setup</span></h1><p>Nothing is marked connected until Signal has actually received it.</p></div><div className="setup-env-switch" aria-label="Environment"><small>ENVIRONMENT</small><button className={environment === 'test' ? 'active' : ''} onClick={() => setEnvironment('test')}>Test</button><button className={environment === 'live' ? 'active live' : ''} onClick={() => setEnvironment('live')}>Live</button></div></div>
    <div className="setup-layout">
      <aside className="setup-rail"><div className="setup-rail-title">YOUR SETUP <span>0{step + 1} / 0{steps.length}</span></div>{steps.map((item, index) => <button key={item.id} className={`setup-rail-step ${step === index ? 'active' : ''} ${step > index ? 'complete' : ''}`} onClick={() => setStep(index)}><span className="setup-rail-number">{step > index ? <Check size={13}/> : `0${index + 1}`}</span><span><b>{item.label}</b><small>{item.hint}</small></span></button>)}<div className="setup-rail-help"><ShieldCheck size={16}/><span><b>Your secrets stay yours</b><small>Never paste signing secrets, API tokens or private keys into this dashboard.</small></span></div></aside>
      <main className="setup-panel">
        {step === 0 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 01 / CONNECT</span><h2>Connect your stack.</h2><p>Pick the tool you build with. It only changes the instructions you see.</p></div>
          <div className="setup-stack-summary"><div className="setup-stack-mark"><BrandLogo kind={LOGO[project.workflow] ?? 'github'}/></div><div><b>{workflow?.title || 'Custom backend'}</b><small>{workflow?.description}</small></div><span>WORKFLOW {workflow?.number || '03'}</span></div>
          <div className="setup-form-grid"><label className="setup-field"><span>Builder</span><select value={builder} onChange={event => setBuilder(event.target.value)}>{BUILDERS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
          <div className="setup-guidance"><b>Notes for this stack</b><ul>{(NOTES[project.workflow] ?? NOTES.custom).map(note => <li key={note}>{note}</li>)}</ul></div>
          <div className="setup-panel-actions"><span>You can change this any time.</span><button className="button button-blue" onClick={() => setStep(1)}>Continue <ArrowRight size={14}/></button></div>
        </>}
        {step === 1 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 02 / INSTALL</span><h2>Add monitoring to your app.</h2><p>One file with no dependencies, one server key, a few lines around your handler.</p></div>
          <div className="setup-key-card"><div className="setup-key-icon"><Download size={17}/></div><div><b>1. Add the SDK file</b><p>Server code only. It disables itself in a browser.</p></div><a className="button button-secondary" href="/signal-sdk.mjs" download="signal-sdk.mjs">Download signal-sdk.mjs</a></div>
          <div className="setup-key-card"><div className="setup-key-icon"><KeyRound size={17}/></div><div><b>2. Create the {environment} ingestion key</b><p>Shown once, stored only as a hash. At most two active keys per environment.</p>
            <label className="setup-field"><span>Key label</span><input value={label} maxLength={60} onChange={event => setLabel(event.target.value)}/></label>
            {secret && <><small className="setup-success">Copy it now; it will not be shown again.</small><div className="setup-one-time-key"><code>{secret}</code><button type="button" onClick={() => copy(secret, 'Key')}>Copy key</button></div></>}
            <small>Set two server variables: SIGNAL_API_KEY (this key) and SIGNAL_INGEST_URL = <code>{config.apiBaseUrl}</code></small>
          </div><button className="button button-secondary" disabled={busy} onClick={createKey}>Generate {environment} key</button></div>
          <div className="setup-code-head"><span><Terminal size={13}/> 3. {snippet.file}</span><button onClick={() => copy(snippet.code, 'Snippet')}><Clipboard size={13}/>Copy snippet</button></div>
          <pre className="setup-code-block"><code>{snippet.code}</code></pre>
          {project.workflow === 'supabase' && <>
            <div className="setup-code-head"><span><Terminal size={13}/> Also using Resend? {RESEND_SNIPPET.file}</span><button onClick={() => copy(RESEND_SNIPPET.code, 'Resend snippet')}><Clipboard size={13}/>Copy snippet</button></div>
            <pre className="setup-code-block"><code>{RESEND_SNIPPET.code}</code></pre>
          </>}
          <div className="setup-ai-prompt"><b>Or give this to your AI builder</b><p>Includes the pattern above and notes for {BUILDERS.find(item => item.id === builder)?.name}. It contains no key.</p><button type="button" onClick={() => copy(installPrompt(project.workflow, builder), 'Prompt')}>Copy AI-builder prompt <Clipboard size={12}/></button></div>
          <BuilderGuide workflow={project.workflow} builder={builder} name={BUILDERS.find(item => item.id === builder)?.name}/>
          <div className="setup-panel-actions"><span>Deploy, then check the connection.</span><button className="button button-blue" onClick={() => setStep(2)}>Continue to verify <ArrowRight size={14}/></button></div>
        </>}
        {step === 2 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 03 / VERIFY</span><h2>Make sure Signal can hear your app.</h2><p>Run the two calls below in your deployed app. This page checks every few seconds.</p></div>
          <div className="setup-code-head"><span><Terminal size={13}/> connection check</span><button onClick={() => copy(CHECK_SNIPPET, 'Code')}><Clipboard size={13}/>Copy</button></div>
          <pre className="setup-code-block"><code>{CHECK_SNIPPET}</code></pre>
          {status.error && <ErrorState error={status.error} onRetry={status.reload}/>}
          {!status.error && !status.data && <Loading what="status"/>}
          {status.data && <div className="setup-check-list">
            <Status done={status.data.activeKeys > 0} title="Active key" detail={status.data.activeKeys > 0 ? `${status.data.activeKeys} active` : 'Create a key in step 2'}/>
            <Status done={Boolean(status.data.pingSeenAt)} title="Ping received" detail={status.data.pingSeenAt ? formatTime(status.data.pingSeenAt) : 'monitor.ping() has not reached us'}/>
            <Status done={Boolean(status.data.firstTestEventAt)} title="Test event received" detail={status.data.firstTestEventAt ? formatTime(status.data.firstTestEventAt) : 'monitor.sendTestEvent() has not reached us'}/>
            <Status done={Boolean(status.data.firstEventAt)} title="First real event" detail={status.data.firstEventAt ? formatTime(status.data.firstEventAt) : 'Appears when your provider calls the handler'}/>
          </div>}
          {!received && polls >= MAX_POLLS && <button className="button button-secondary" onClick={() => setPolls(0)}>Check again</button>}
          <div className="setup-troubleshoot"><b>Nothing arrived?</b><p>Check that the key belongs to this environment, SIGNAL_INGEST_URL is set, the app was redeployed, and the SDK runs on the server. Never paste the key into browser code.</p></div>
          <WebhookDiagnosis projectId={project.id} env={environment}/>
          <div className="setup-panel-actions"><span>{received ? 'Connected.' : 'Setup stays pending until an event arrives.'}</span><button className="button button-blue" onClick={() => setStep(3)}>See readiness <ArrowRight size={14}/></button></div>
        </>}
        {step === 3 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 04 / READINESS</span><h2>What your {environment} data shows.</h2><p>Checks use only what your app has reported to Signal. Test events are left out.</p></div>
          <Readiness key={environment} projectId={project.id} env={environment}/>
          <div className="setup-panel-actions"><span>Checks also refresh after new webhooks.</span><button className="button button-blue" onClick={() => navigate('/app/overview')}>Open workspace <ArrowRight size={14}/></button></div>
        </>}
        {toast && <div className="setup-notice" role="status">{toast}</div>}
      </main>
    </div>
  </div>;
}
