import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, CircleAlert, CircleDashed, KeyRound, ShieldCheck, Terminal } from 'lucide-react';
import { Eyebrow } from '../components/UI';
import BrandLogo from '../components/BrandLogo';
import { KeyLimitNote, keysFull } from '../components/console/ApiKeys';
import BuilderGuide from '../components/console/BuilderGuide';
import CopyButton from '../components/console/CopyButton';
import { ErrorState, Loading } from '../components/console/States';
import WebhookDiagnosis from '../components/console/WebhookDiagnosis';
import { BUILDERS } from '../components/console/FixPrompt';
import { supportedWorkflows } from '../config/marketingIntegrations';
import { useProjects } from '../context/AppContext';
import { api } from '../lib/api';
import { config, isLocalAddress } from '../lib/config';
import { formatTime } from '../lib/format';
import { CHECK_SNIPPET, GITHUB_SNIPPET, installPrompt, RESEND_SNIPPET, ROUTE_SNIPPETS, routePrompt, SDK_INSTALL, SNIPPETS } from '../lib/snippets';
import { useLoad } from '../lib/useLoad';
import { useToast } from '../lib/useToast';
import { copyText } from '../lib/clipboard';

const steps = [
  { id: 'connect', label: 'Your app', hint: 'What you built it with' },
  { id: 'install', label: 'Add Signal', hint: 'One key, one prompt' },
  { id: 'verify', label: 'Test it', hint: 'Check Signal can hear your app' },
  { id: 'readiness', label: 'Health check', hint: 'What looks wrong so far' },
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
  return <div className="setup-check-row"><span className={`setup-check-status ${done ? 'pass' : 'unknown'}`}>{done ? <CheckCircle2 size={15}/> : <CircleDashed size={15}/>}</span><span><b>{title}</b><small>{detail}</small></span><em className={done ? 'pass' : 'unknown'}>{done ? 'DONE' : 'WAITING'}</em></div>;
}

const TONE = { pass: 'pass', fail: 'unknown', unknown: 'unknown' };
const WORD = { pass: 'GOOD', fail: 'FIX THIS', unknown: 'NOT SURE' };
// Read-only marks: a plain ring would look like something to tick.
const MARK = { pass: CheckCircle2, fail: CircleAlert, unknown: CircleDashed };

/** Recomputes on open. Unknown is shown as unknown, never as done. */
function Readiness({ projectId, env }) {
  const run = useLoad(() => api.runReadiness({ projectId, env }), [projectId, env]);
  if (run.error) return <ErrorState error={run.error} onRetry={run.reload}/>;
  if (!run.data) return <Loading what="the health check"/>;
  const { summary, checks } = run.data;
  return <>
    <p>{summary.pass} good, {summary.fail} to fix, {summary.unknown} not sure. “Not sure” means your app has not sent enough yet.</p>
    <div className="setup-check-list">{checks.map(check => { const Mark = MARK[check.status] ?? CircleDashed; return <div className="setup-check-row" key={check.id}>
      <span className={`setup-check-status ${TONE[check.status]}`}><Mark size={15}/></span>
      <span><b>{check.title}</b>
        {check.observed && <small>{check.observed}</small>}
        {check.evidence.length > 0 && <small>{check.evidence.map(item => `${item.label}: ${item.key.startsWith('last_') ? formatTime(item.value) : item.value}`).join(' · ')}</small>}
        {check.causes.length > 0 && <small>Likely why: {check.causes.join(' ')}</small>}
        {check.steps.map(item => <small key={item}>Do this: {item}</small>)}
        <details><summary><small>What this check cannot see</small></summary><small>{check.cannotKnow}</small></details>
      </span>
      <em className={TONE[check.status]}>{WORD[check.status]}</em>
    </div>; })}</div>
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

// The builder shown first for each stack; the user can pick another.
const FIRST_BUILDER = { supabase: 'lovable', vercel: 'v0', custom: 'cursor' };

function SetupFlow({ project }) {
  const navigate = useNavigate();
  const { environment, setEnvironment } = useProjects();
  const workflow = supportedWorkflows.find(item => item.id === project.workflow);
  const [step, setStep] = useState(0);
  const [builder, setBuilder] = useState(FIRST_BUILDER[project.workflow] ?? 'cursor');
  const [label, setLabel] = useState('setup');
  const [secret, setSecret] = useState(null);
  const [busy, setBusy] = useState(false);
  const [polls, setPolls] = useState(0);
  const [toast, notify] = useToast();
  const args = { projectId: project.id, env: environment };
  const status = useLoad(() => api.getSetupStatus(args), [project.id, environment, step]);
  const snippet = SNIPPETS[project.workflow] ?? SNIPPETS.custom;
  const isSupabase = project.workflow === 'supabase'; // Deno imports from npm: by URL, everything else installs it
  const received = Boolean(status.data?.firstTestEventAt || status.data?.firstEventAt);
  const routes = ROUTE_SNIPPETS[project.workflow]; // workflows B and C only

  useEffect(() => { setSecret(null); setPolls(0); }, [environment]);
  // Bounded polling while the verify step is open.
  useEffect(() => {
    if (step !== 2 || received || polls >= MAX_POLLS) return undefined;
    const timer = setTimeout(() => { setPolls(count => count + 1); status.reload(); }, POLL_MS);
    return () => clearTimeout(timer);
  }, [step, received, polls]);

  const copy = async (text, what) => {
    const copied = await copyText(text);
    notify(copied ? `${what} copied.` : 'Clipboard unavailable. Select the text and copy it.');
    return copied;
  };
  const createKey = async () => {
    setBusy(true);
    try {
      const created = await api.createApiKey({ ...args, body: { label: label.trim() || 'setup' } });
      setSecret(created.secret);
      status.reload();
    } catch (error) { notify(error.message); status.reload(); } // another tab may have taken the last slot
    finally { setBusy(false); }
  };

  return <div className="setup-page">
    <div className="setup-topline"><Link to="/app/projects" className="back-link"><ArrowLeft size={14}/> Projects</Link><span>PROJECT SETUP <i/> {workflow?.number || '03'}</span></div>
    <div className="setup-project-head"><div><Eyebrow>CONNECT YOUR APPLICATION</Eyebrow><h1>{project.name}<span> / Setup</span></h1><p>Nothing is marked connected until Signal has actually received it.</p></div><div className="setup-env-switch" aria-label="Environment"><small>ENVIRONMENT</small><button className={environment === 'test' ? 'active' : ''} onClick={() => setEnvironment('test')}>Test</button><button className={environment === 'live' ? 'active live' : ''} onClick={() => setEnvironment('live')}>Live</button></div></div>
    <div className="setup-layout">
      <aside className="setup-rail"><div className="setup-rail-title">YOUR SETUP <span>0{step + 1} / 0{steps.length}</span></div>{steps.map((item, index) => <button key={item.id} className={`setup-rail-step ${step === index ? 'active' : ''} ${step > index ? 'complete' : ''}`} onClick={() => setStep(index)}><span className="setup-rail-number">{step > index ? <Check size={13}/> : `0${index + 1}`}</span><span><b>{item.label}</b><small>{item.hint}</small></span></button>)}<div className="setup-rail-help"><ShieldCheck size={16}/><span><b>Your secrets stay yours</b><small>Never paste signing secrets, API tokens or private keys into this dashboard.</small></span></div></aside>
      <main className="setup-panel">
        {step === 0 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 01 / CONNECT</span><h2>What did you build with?</h2><p>It only changes the instructions you see.</p></div>
          <div className="setup-stack-summary"><div className="setup-stack-mark"><BrandLogo kind={LOGO[project.workflow] ?? 'github'}/></div><div><b>{workflow?.title || 'Custom backend'}</b><small>{workflow?.description}</small></div><span>WORKFLOW {workflow?.number || '03'}</span></div>
          <div className="setup-form-grid"><label className="setup-field"><span>I built my app with</span><select value={builder} onChange={event => setBuilder(event.target.value)}>{BUILDERS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
          <details className="setup-guidance"><summary>Technical notes (the prompt for your AI builder covers the setup)</summary><ul>{(NOTES[project.workflow] ?? NOTES.custom).map(note => <li key={note}>{note}</li>)}</ul></details>
          <div className="setup-panel-actions"><span>You can change this any time.</span><button className="button button-blue" onClick={() => setStep(1)}>Continue <ArrowRight size={14}/></button></div>
        </>}
        {step === 1 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 02 / ADD SIGNAL</span><h2>Add Signal to your app.</h2><p>Save two secrets, then ask your AI builder to connect Signal. There is no file to download. Your app keeps working if Signal is down.</p></div>
          <div className="setup-key-card"><div className="setup-key-icon"><KeyRound size={17}/></div><div><b>1. Save two secrets where your app runs</b><p>Create your {environment} key. You will see it only once.</p>
            <label className="setup-field"><span>Name for this key</span><input value={label} maxLength={60} onChange={event => setLabel(event.target.value)}/></label>
            <KeyLimitNote env={environment} activeKeys={status.data?.activeKeys} justCreated={Boolean(secret)}/>
            {secret && <><small className="setup-success">Copy it now; it will not be shown again.</small><div className="setup-one-time-key"><code>{secret}</code><CopyButton plain label="Copy key" onCopy={() => copy(secret, 'Key')}/></div></>}
            <div><small>SIGNAL_API_KEY = the key you create here</small></div>
            <div><small>SIGNAL_INGEST_URL = <code>{config.ingestUrl}</code></small></div>
            {isLocalAddress(config.ingestUrl) && <div><small>This address works only on this computer. An app that is online cannot reach it: Signal needs a public address first.</small></div>}
          </div><button className="button button-secondary" disabled={busy || keysFull(status.data?.activeKeys)} onClick={createKey}>Create {environment} key</button></div>
          <div className="setup-ai-prompt"><b>2. Ask your AI builder to connect it</b><p>Copy this prompt and paste it into {BUILDERS.find(item => item.id === builder)?.name}. Your key is not in it.</p><CopyButton trailing label="Copy prompt for your AI builder" onCopy={() => copy(installPrompt(project.workflow, builder), 'Prompt')}/></div>
          <BuilderGuide workflow={project.workflow} builder={builder} name={BUILDERS.find(item => item.id === builder)?.name}/>
          <details className="setup-guidance"><summary>See the code, or add it yourself</summary>
            {!isSupabase && <p>Install the package: <code>{SDK_INSTALL}</code>. With pnpm or Yarn, use <code>pnpm add</code> or <code>yarn add</code> and the same package name.</p>}
            <p>If your builder cannot load the npm package, <a href="/signal-sdk.mjs" download="signal-sdk.mjs">download signal-sdk.mjs</a>, put it next to your webhook code and change the import to <code>./signal-sdk.mjs</code>.</p>
            <div className="setup-code-head"><span><Terminal size={13}/> {snippet.file}</span><CopyButton onCopy={() => copy(snippet.code, 'Code')}/></div>
            <pre className="setup-code-block"><code>{snippet.code}</code></pre>
            {project.workflow === 'custom' && <>
              <div className="setup-code-head"><span><Terminal size={13}/> Also receiving GitHub webhooks? {GITHUB_SNIPPET.file}</span><CopyButton onCopy={() => copy(GITHUB_SNIPPET.code, 'GitHub code')}/></div>
              <pre className="setup-code-block"><code>{GITHUB_SNIPPET.code}</code></pre>
            </>}
            {isSupabase && <>
              <div className="setup-code-head"><span><Terminal size={13}/> Also using Resend? {RESEND_SNIPPET.file}</span><CopyButton onCopy={() => copy(RESEND_SNIPPET.code, 'Resend code')}/></div>
              <pre className="setup-code-block"><code>{RESEND_SNIPPET.code}</code></pre>
            </>}
          </details>
          {routes && <details className="setup-guidance"><summary>Also watch your API routes (optional)</summary>
            <p>Shows failing and slow routes, refused sign-ins and unexpected answers from outside APIs. It uses the same npm package as your webhook.</p>
            <CopyButton trailing label="Copy route prompt for your AI builder" onCopy={() => copy(routePrompt(project.workflow, builder), 'Prompt')}/>
            <div className="setup-code-head"><span><Terminal size={13}/> {routes.file}</span><CopyButton onCopy={() => copy(routes.code, 'Route code')}/></div>
            <pre className="setup-code-block"><code>{routes.code}</code></pre>
          </details>}
          <div className="setup-panel-actions"><span>Publish your app, then test it.</span><button className="button button-blue" onClick={() => setStep(2)}>Test it <ArrowRight size={14}/></button></div>
        </>}
        {step === 2 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 03 / TEST IT</span><h2>Make sure Signal can hear your app.</h2><p>Publish your app, then make a test payment (or send a test event from your provider). This page checks every few seconds.</p></div>
          {status.error && <ErrorState error={status.error} onRetry={status.reload}/>}
          {!status.error && !status.data && <Loading what="status"/>}
          {status.data && <div className="setup-check-list">
            <Status done={status.data.activeKeys > 0} title="Key created" detail={status.data.activeKeys > 0 ? `${status.data.activeKeys} active` : 'Create a key in step 2'}/>
            <Status done={Boolean(status.data.firstEventAt)} title="First webhook received" detail={status.data.firstEventAt ? formatTime(status.data.firstEventAt) : 'Appears when your provider calls your app'}/>
          </div>}
          {!received && polls >= MAX_POLLS && <button className="button button-secondary" onClick={() => setPolls(0)}>Check again</button>}
          <details className="setup-guidance"><summary>Test without a payment (needs a line of code)</summary>
            <p>Ask your AI builder to run these two lines once in your published app.</p>
            <div className="setup-code-head"><span><Terminal size={13}/> connection check</span><CopyButton label="Copy" onCopy={() => copy(CHECK_SNIPPET, 'Code')}/></div>
            <pre className="setup-code-block"><code>{CHECK_SNIPPET}</code></pre>
            {status.data && <div className="setup-check-list">
              <Status done={Boolean(status.data.pingSeenAt)} title="Ping received" detail={status.data.pingSeenAt ? formatTime(status.data.pingSeenAt) : 'monitor.ping() has not reached us'}/>
              <Status done={Boolean(status.data.firstTestEventAt)} title="Test event received" detail={status.data.firstTestEventAt ? formatTime(status.data.firstTestEventAt) : 'monitor.sendTestEvent() has not reached us'}/>
            </div>}
          </details>
          <div className="setup-troubleshoot"><b>Nothing arrived?</b><p>Check that both secrets are saved, you published again after saving them, and the key matches the Test or Live switch above.</p></div>
          <WebhookDiagnosis projectId={project.id} env={environment}/>
          <div className="setup-panel-actions"><span>{received ? 'Connected.' : 'Waiting for your app.'}</span><button className="button button-blue" onClick={() => setStep(3)}>Run health check <ArrowRight size={14}/></button></div>
        </>}
        {step === 3 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 04 / HEALTH CHECK</span><h2>What looks wrong so far.</h2><p>Based only on what your app has sent to Signal in {environment}. Test events are left out.</p></div>
          <Readiness key={environment} projectId={project.id} env={environment}/>
          <div className="setup-panel-actions"><span>Checks also refresh after new webhooks.</span><button className="button button-blue" onClick={() => navigate('/app/overview')}>Open workspace <ArrowRight size={14}/></button></div>
        </>}
        {toast && <div className="setup-notice" role="status">{toast}</div>}
      </main>
    </div>
  </div>;
}
