import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Circle, Clipboard, Code2, ExternalLink, KeyRound, ShieldCheck, Terminal, TriangleAlert, Wifi, XCircle } from 'lucide-react';
import { Eyebrow } from '../components/UI';
import BrandLogo from '../components/BrandLogo';
import { supportedWorkflows } from '../config/marketingIntegrations';
import { useProjects } from '../context/AppContext';
import * as onboarding from '../lib/onboardingAdapter';

const steps = [
  { id: 'connect', label: 'Connect stack', hint: 'Tell us where your app runs' },
  { id: 'install', label: 'Install monitoring', hint: 'Add the lightweight integration' },
  { id: 'verify', label: 'Verify connection', hint: 'Confirm data reaches Signal' },
  { id: 'readiness', label: 'Readiness checks', hint: 'Review production configuration' },
];
const readinessByWorkflow = {
  supabase: [['webhook_endpoint','Edge Function endpoint is reachable'],['signature','Stripe signature verification evidence'],['jwt_gateway','Webhook gateway JWT configuration'],['service_role','Server-side service-role usage evidence'],['environment_variables','Required Supabase secrets are present'],['duplicate_safety','Duplicate-event safety evidence'],['database_writes','Database write outcomes are reported'],['environment_keys','Test and Live modes are consistent'],['ingestion','Monitoring is receiving events']],
  vercel: [['environment_variables','Required variables exist in each Vercel scope'],['public_prefix','No secret-like variable uses NEXT_PUBLIC_'],['production_urls','No localhost or preview URL in production config'],['timeout_headroom','Function timeout headroom'],['cors','CORS preflight configuration'],['oauth','OAuth redirect configuration is consistent'],['signature','Stripe raw-body signature verification'],['environment_keys','Preview and Production are separated'],['ingestion','Monitoring is receiving events']],
  custom: [['outbound_timeouts','Outbound API calls have timeouts'],['error_handling','Request and handler errors are reported'],['auth_failures','401/403 behaviour is observable by route'],['response_shape','Response shape checks are configured'],['third_party_shape','Third-party API response expectations are configured'],['github','GitHub webhook signature verification'],['duplicate_safety','Webhook duplicate-event safety evidence'],['environment_keys','Test and Live modes are consistent'],['ingestion','Monitoring is receiving events']],
};
const snippets = {
  supabase: `// Supabase Edge Function: install the Signal SDK using the
// Deno-compatible quickstart for your project.
// Keep signing secrets in Supabase secrets, never in this dashboard.
import { monitor } from "YOUR_SIGNAL_SDK_IMPORT";

Deno.serve(monitor.edge(async (req, ctx) => {
  // Verify the provider signature against the raw request body.
  // Report meaningful handler outcomes with ctx.step(...).
  return new Response("ok");
}));`,
  vercel: `// Next.js App Router route handler
// Use req.text() for raw webhook verification before parsing JSON.
import { monitor } from "YOUR_SIGNAL_SDK_IMPORT";

export const POST = monitor.route(async (req, ctx) => {
  // Verify signature, then process the event.
  // Report the final business outcome with ctx.step(...).
  return new Response("ok");
}, { name: "stripe-webhook" });`,
  custom: `// Express / Fastify integration
// Select the matching framework adapter from the published SDK quickstart.
// Register raw-body signature verification before JSON parsing.
import { monitor } from "YOUR_SIGNAL_SDK_IMPORT";

// Wrap the declared route template with the Express or Fastify adapter.
// Verify the provider signature, then process the event.
// Report the final business outcome with ctx.step(...).
// Track outbound calls with explicit timeout and response expectations.`,
};
const workflowKey = id => id === 'supabase' ? 'supabase' : id === 'vercel' ? 'vercel' : 'custom';
const emptyReadiness = workflowId => (readinessByWorkflow[workflowKey(workflowId)] || readinessByWorkflow.custom).map(([id, label]) => ({ id, label, status: 'unknown', evidence: 'Not checked yet' }));

function Field({ label, value, onChange, placeholder, help, type = 'text' }) {
  return <label className="setup-field"><span>{label}</span><input type={type} value={value || ''} onChange={e => onChange(e.target.value)} placeholder={placeholder || ''}/>{help && <small>{help}</small>}</label>;
}
function Choice({ label, value, onChange, options }) {
  return <label className="setup-field"><span>{label}</span><select value={value || ''} onChange={e => onChange(e.target.value)}><option value="">Choose one</option>{options.map(option => <option value={option.value} key={option.value}>{option.label}</option>)}</select></label>;
}

export default function Setup() {
  const { projectId } = useParams();
  const navigate = useNavigate();
  const { projects, selectProject } = useProjects();
  const project = projects.find(item => item.id === projectId);
  const workflow = useMemo(() => supportedWorkflows.find(item => item.id === project?.workflowId), [project]);
  const kind = workflowKey(project?.workflowId);
  const [step, setStep] = useState(0);
  const [environment, setEnvironment] = useState('test');
  const [config, setConfig] = useState({});
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [testResult, setTestResult] = useState(null);
  const [keyResult, setKeyResult] = useState(null);
  const [copied, setCopied] = useState(false);
  const [checks, setChecks] = useState(() => emptyReadiness(project?.workflowId));
  useEffect(() => { if (projectId) selectProject(projectId); }, [projectId]);
  if (!project) return <div className="setup-missing"><TriangleAlert/><h2>Project not found</h2><p>This project may have been removed or is not available in this workspace.</p><Link to="/app/projects">Back to projects</Link></div>;

  const update = (key, value) => { setConfig(current => ({ ...current, [key]: value })); setSaved(false); };
  const saveConfig = async () => {
    setBusy(true); setNotice('');
    try {
      const result = await onboarding.saveWorkflowConfiguration(project.id, project.workflowId, { ...config, environment });
      setSaved(true); setNotice(result.mode === 'preview' ? 'Saved in this preview session only. Connect the project API to persist configuration.' : 'Configuration saved.');
    } catch (error) { setNotice(error.message || 'Could not save configuration.'); }
    finally { setBusy(false); }
  };
  const generateKey = async () => {
    setBusy(true); setNotice('');
    try { const result = await onboarding.createProjectApiKey(project.id, environment); setKeyResult(result); setNotice(result.message); }
    catch (error) { setNotice(error.message || 'Could not create API key.'); }
    finally { setBusy(false); }
  };
  const sendTest = async () => {
    setBusy(true); setNotice('');
    try { const result = await onboarding.submitTestEvent(project.id, environment); setTestResult(result); setNotice(result.message); }
    catch (error) { setNotice(error.message || 'Could not send test event.'); }
    finally { setBusy(false); }
  };
  const copySnippet = async () => {
    try { await navigator.clipboard.writeText(snippets[kind]); setCopied(true); window.setTimeout(() => setCopied(false), 1800); }
    catch { setNotice('Clipboard access unavailable. Select and copy the snippet manually.'); }
  };
  const runChecks = async () => {
    setBusy(true);
    try { const result = await onboarding.runReadinessChecks(project.id, environment); if (result.checks?.length) setChecks(result.checks); else setNotice('Readiness checks are not connected yet. Checks remain Unknown rather than being marked as passed.'); }
    catch (error) { setNotice(error.message || 'Could not load readiness checks.'); }
    finally { setBusy(false); }
  };
  const next = () => { if (step < 3) { setStep(step + 1); setNotice(''); } else navigate('/app/overview'); };

  return <div className="setup-page">
    <div className="setup-topline"><Link to="/app/projects" className="back-link"><ArrowLeft size={14}/> Projects</Link><span>PROJECT SETUP <i/> {workflow?.number || 'CUSTOM'}</span></div>
    <div className="setup-project-head"><div><Eyebrow>CONNECT YOUR APPLICATION</Eyebrow><h1>{project.name}<span> / Setup</span></h1><p>One step at a time. Save non-secret configuration as you go; connection status is only confirmed by real service responses.</p></div><div className="setup-env-switch" aria-label="Environment"><small>ENVIRONMENT</small><button className={environment === 'test' ? 'active' : ''} onClick={() => { setEnvironment('test'); setKeyResult(null); setTestResult(null); setChecks(emptyReadiness(project.workflowId)); }}>Test</button><button className={environment === 'live' ? 'active live' : ''} onClick={() => { setEnvironment('live'); setKeyResult(null); setTestResult(null); setChecks(emptyReadiness(project.workflowId)); }}>Live</button></div></div>
    <div className="setup-layout">
      <aside className="setup-rail"><div className="setup-rail-title">YOUR SETUP <span>0{step + 1} / 04</span></div>{steps.map((item, index) => <button key={item.id} className={`setup-rail-step ${step === index ? 'active' : ''} ${step > index ? 'complete' : ''}`} onClick={() => index <= step && setStep(index)} disabled={index > step}><span className="setup-rail-number">{step > index ? <Check size={13}/> : `0${index + 1}`}</span><span><b>{item.label}</b><small>{item.hint}</small></span></button>)}<div className="setup-rail-help"><ShieldCheck size={16}/><span><b>Your secrets stay yours</b><small>Never paste signing secrets, API tokens or private keys into this setup form.</small></span></div></aside>
      <main className="setup-panel">
        {step === 0 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 01 / CONNECT</span><h2>Connect your stack.</h2><p>Tell Signal where your application and its services live. We only ask for configuration metadata here.</p></div>
          <div className="setup-stack-summary"><div className="setup-stack-mark"><BrandLogo kind={kind === 'supabase' ? 'supabase' : kind === 'vercel' ? 'vercel' : 'github'}/></div><div><b>{workflow?.title || 'Custom backend'}</b><small>{workflow?.description}</small></div><span>WORKFLOW {workflow?.number || 'C'}</span></div>
          {kind === 'supabase' && <div className="setup-form-grid"><Field label="Supabase project URL" value={config.supabaseUrl} onChange={v => update('supabaseUrl', v)} placeholder="https://your-project.supabase.co" help="Project URL only. Do not paste anon or service-role keys."/><Field label="Edge Function name" value={config.edgeFunction} onChange={v => update('edgeFunction', v)} placeholder="stripe-webhook"/><div className="setup-provider-choice"><b>Provider integrations</b><p>Choose the services this project uses. Provider secrets are configured in your provider dashboard, not here.</p><label><input type="checkbox" checked={config.stripe !== false} onChange={e => update('stripe', e.target.checked)}/> Stripe webhooks</label><label><input type="checkbox" checked={Boolean(config.resend)} onChange={e => update('resend', e.target.checked)}/> Resend email events <em>Optional</em></label></div><Field label="Required environment variable names" value={config.envNames} onChange={v => update('envNames', v)} placeholder="STRIPE_WEBHOOK_SECRET, SUPABASE_URL" help="Names only. Signal reports missing names; never paste their values."/><Field label="Webhook function URL" value={config.webhookUrl} onChange={v => update('webhookUrl', v)} placeholder="https://…/functions/v1/stripe-webhook" help="Used for endpoint reachability checks. Do not include credentials in the URL."/></div>}
          {kind === 'vercel' && <div className="setup-form-grid"><Field label="Production URL" value={config.productionUrl} onChange={v => update('productionUrl', v)} placeholder="https://your-app.com" help="Use your public production origin."/><Field label="Preview URL" value={config.previewUrl} onChange={v => update('previewUrl', v)} placeholder="https://your-app-git-branch.vercel.app"/><Field label="Stripe webhook route" value={config.webhookRoute} onChange={v => update('webhookRoute', v)} placeholder="/api/webhooks/stripe"/><Choice label="Next.js router" value={config.router} onChange={v => update('router', v)} options={[{value:'app',label:'App Router'},{value:'pages',label:'Pages Router'}]}/><Field label="Required environment variable names" value={config.envNames} onChange={v => update('envNames', v)} placeholder="STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET" help="Names only. Configure values in Vercel's environment settings."/><div className="setup-provider-choice"><b>Stripe integration</b><p>Configure the signing secret in Vercel Environment Variables for each deployment scope.</p><label><input type="checkbox" checked={config.stripe !== false} onChange={e => update('stripe', e.target.checked)}/> Stripe webhooks</label></div></div>}
          {kind === 'custom' && <div className="setup-form-grid"><Choice label="Backend framework" value={config.framework} onChange={v => update('framework', v)} options={[{value:'express',label:'Express'},{value:'fastify',label:'Fastify'},{value:'custom-node',label:'Custom Node.js'}]}/><Choice label="Deployment environment" value={config.runtime} onChange={v => update('runtime', v)} options={[{value:'server',label:'Long-running server'},{value:'serverless',label:'Serverless'},{value:'replit',label:'Replit deployment'}]}/><Field label="Public API base URL" value={config.apiUrl} onChange={v => update('apiUrl', v)} placeholder="https://api.your-app.com"/><Field label="Webhook route" value={config.webhookRoute} onChange={v => update('webhookRoute', v)} placeholder="/webhooks/github"/><Field label="Expected API response status codes" value={config.expectedStatuses} onChange={v => update('expectedStatuses', v)} placeholder="200, 201" help="Optional. Response shape rules are configured after the SDK is connected."/><div className="setup-provider-choice"><b>External services</b><p>Select services you want to monitor. Credentials remain in your application or provider.</p><label><input type="checkbox" checked={config.github !== false} onChange={e => update('github', e.target.checked)}/> GitHub webhooks</label><label><input type="checkbox" checked={Boolean(config.externalApi)} onChange={e => update('externalApi', e.target.checked)}/> Third-party API response checks</label></div></div>}
          {kind === 'supabase' && <div className="setup-guidance"><b>Supabase-specific setup notes</b><ul><li>For provider webhooks, configure gateway JWT behavior explicitly. The project specification calls out `verify_jwt=false` with provider signature verification at the handler.</li><li>Verify Stripe signatures against the raw body using the Deno-compatible async crypto path.</li><li>Report database `{data, error}` outcomes explicitly. Zero-row writes can still be a failure.</li><li>Keep the service-role key server-side in Supabase secrets. Never enter it here.</li></ul></div>}
          {kind === 'vercel' && <div className="setup-guidance"><b>Vercel-specific setup notes</b><ul><li>Configure variables separately for Production, Preview and Development. Changes require a redeploy.</li><li>Use `req.text()` before parsing a Stripe webhook body in App Router routes.</li><li>`NEXT_PUBLIC_` values are exposed in the browser bundle. Never use that prefix for secrets.</li><li>Preview and Production URLs, CORS preflight and declared OAuth redirects are checked separately.</li></ul></div>}
          {kind === 'custom' && <div className="setup-guidance"><b>Custom backend setup notes</b><ul><li>Choose Express or Fastify so the correct middleware and route-template adapter can be used.</li><li>For Express webhooks, register raw-body parsing before `express.json()` on the webhook route.</li><li>Third-party response checks compare status and response shape, not sensitive response values.</li><li>GitHub failed deliveries are not automatically redelivered; keep delivery IDs available for investigation.</li></ul></div>}
          <div className="setup-privacy-note"><ShieldCheck size={15}/><span><b>Metadata only</b><small>Signal does not need your provider signing secrets or full webhook payloads to configure this project.</small></span></div>
          <div className="setup-panel-actions"><span>Configuration can be updated later.</span><button className="button button-blue" disabled={busy} onClick={saveConfig}>{busy ? 'Saving…' : 'Save connection details'} <ArrowRight size={14}/></button></div>
        </>}
        {step === 1 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 02 / INSTALL</span><h2>Add monitoring to your app.</h2><p>Use the matching snippet or paste the setup prompt into your AI builder. Review it before applying changes.</p></div>
          <div className="setup-install-tabs"><span className="active"><Code2 size={14}/> Code snippet</span><span><SparklesFallback/> AI-builder instructions are provided below the snippet</span></div>
          <div className="setup-code-head"><span><Terminal size={13}/> {kind === 'supabase' ? 'supabase/functions/...' : kind === 'vercel' ? 'app/api/.../route.ts' : 'src/server.ts'}</span><button onClick={copySnippet}><Clipboard size={13}/>{copied ? 'Copied' : 'Copy snippet'}</button></div>
          <pre className="setup-code-block"><code>{snippets[kind]}</code></pre>
          <div className="setup-ai-prompt"><b>Prompt for your AI builder</b><p>Integrate server-side reliability monitoring into this project using the code pattern above. Preserve existing business logic. Verify webhook signatures against the raw body before parsing. Report handler outcomes and database write results. Keep secrets in server-side environment variables. Do not expose keys in browser code, log payloads, or change the handler's existing error semantics. Add tests for success, invalid signature, duplicate delivery and failed database writes.</p><button type="button" onClick={async () => { try { await navigator.clipboard.writeText('Integrate server-side reliability monitoring into this project. Preserve business logic. Verify webhook signatures against the raw body before parsing. Report handler outcomes and database write results. Keep secrets in server-side environment variables. Never expose keys in browser code or log payloads. Add tests for success, invalid signature, duplicate delivery and failed database writes.'); setCopied(true); } catch { setNotice('Clipboard access unavailable. Select and copy the prompt manually.'); } }}>Copy AI-builder prompt <Clipboard size={12}/></button></div><div className="setup-warning"><TriangleAlert size={15}/><span><b>Integration placeholder</b><small>Replace YOUR_SIGNAL_SDK_IMPORT with the published SDK package/import path once available. This scaffold is illustrative and is not yet executable.</small></span></div>
          <div className="setup-key-card"><div className="setup-key-icon"><KeyRound size={17}/></div><div><b>Project ingestion key</b><p>Keys are created by the server, shown once, stored as hashes and scoped to this environment.</p>{keyResult?.created ? <><small className="setup-success">Key created. Copy it now; it will not be shown again.</small><div className="setup-one-time-key"><code>{keyResult.secret}</code><button type="button" onClick={() => navigator.clipboard?.writeText(keyResult.secret)}>Copy key</button></div></> : <small>{keyResult?.message || 'Backend connection required to generate a real key.'}</small>}</div><button className="button button-secondary" disabled={busy} onClick={generateKey}>Generate {environment} key</button></div>
          <div className="setup-panel-actions"><span>Install the snippet, then generate the environment key.</span><button className="button button-blue" onClick={next}>Continue to test <ArrowRight size={14}/></button></div>
        </>}
        {step === 2 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 03 / VERIFY</span><h2>Make sure Signal can hear your app.</h2><p>Send a test event from your application. A real success state appears only after the ingest API confirms receipt.</p></div>
          <div className="setup-verify-card"><div className="setup-verify-icon"><Wifi size={21}/></div><div><b>First event verification</b><p>Use a non-production test event. Signal should confirm the event ID, environment and receipt time without storing the raw payload.</p><div className="setup-verify-meta"><span><i/> {environment.toUpperCase()} ENVIRONMENT</span><span>PROJECT / {project.id.slice(0, 12)}</span></div></div></div>
          <div className="setup-test-actions"><button className="button button-blue" onClick={sendTest} disabled={busy}>{busy ? 'Sending…' : 'Send test event'} <ArrowRight size={14}/></button><span>Only send after installing the SDK and configuring the key.</span></div>
          {testResult && <div className={`setup-result ${testResult.accepted ? 'success' : 'pending'}`}>{testResult.accepted ? <CheckCircle2 size={16}/> : <TriangleAlert size={16}/>}<span><b>{testResult.accepted ? 'First event received' : 'Ingestion not connected'}</b><small>{testResult.message}</small></span></div>}
          <div className="setup-troubleshoot"><b>Nothing arrived?</b><p>Check that the key belongs to this environment, the SDK is installed server-side, and your app can reach the ingestion endpoint. Never paste the key into browser code or share it in a screenshot.</p><a href="/docs" target="_blank" rel="noreferrer">Open setup troubleshooting <ExternalLink size={12}/></a></div>
          <div className="setup-panel-actions"><span>Unverified setup stays marked as pending.</span><div className="setup-action-group"><button className="button button-secondary" onClick={next}>Continue with checks pending</button><button className="button button-blue" disabled={!testResult?.accepted} onClick={next}>Continue verified <ArrowRight size={14}/></button></div></div>
        </>}
        {step === 3 && <>
          <div className="setup-panel-heading"><span className="setup-step-kicker">STEP 04 / READINESS</span><h2>Review production readiness.</h2><p>Checks use observed evidence. Anything not yet verified stays Unknown; Signal will not invent a green score.</p></div>
          <div className="setup-readiness-toolbar"><span><ShieldCheck size={16}/> {checks.filter(item => item.status === 'pass').length} passed · {checks.filter(item => item.status === 'fail').length} need attention · {checks.filter(item => item.status === 'unknown').length} unknown</span><button className="button button-secondary" onClick={runChecks} disabled={busy}>{busy ? 'Checking…' : 'Refresh checks'}</button></div>
          <div className="setup-check-list">{checks.map(item => <div className="setup-check-row" key={item.id}><span className={`setup-check-status ${item.status}`}>{item.status === 'pass' ? <CheckCircle2 size={15}/> : item.status === 'fail' ? <XCircle size={15}/> : <Circle size={15}/>}</span><span><b>{item.label}</b><small>{item.evidence || (item.status === 'unknown' ? 'No evidence received yet' : '')}</small></span><em className={item.status}>{item.status.toUpperCase()}</em></div>)}</div>
          <div className="setup-readiness-footnote"><TriangleAlert size={14}/><span>Signal cannot inspect provider dashboards or retrieve secrets. OAuth checks compare configuration you declare; they do not verify provider-side settings.</span></div>
          <div className="setup-panel-actions"><span>Setup can continue while checks remain unknown.</span><button className="button button-blue" onClick={() => navigate('/app/overview')}>Open workspace <ArrowRight size={14}/></button></div>
        </>}
        {notice && <div className="setup-notice" role="status">{notice}</div>}
      </main>
    </div>
  </div>;
}
function SparklesFallback(){ return <span className="setup-sparkle">✳</span>; }
