import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Shield } from 'lucide-react';
import AlertRecipients from '../components/console/AlertRecipients';
import ApiKeys from '../components/console/ApiKeys';
import ProjectGate from '../components/console/ProjectGate';
import { Empty, ErrorState, Loading } from '../components/console/States';
import { Button, PageHeading, StatusBadge } from '../components/UI';
import { useAuth, useProjects } from '../context/AppContext';
import { api } from '../lib/api';
import { formatTime, label, RULE_TEXT } from '../lib/format';
import { EMPTY_OAUTH, OAUTH_ISSUE_LABEL, oauthBodyOf, oauthFormOf } from '../lib/oauthForm';
import { EMPTY_RULE, RULE_SOURCE_TEXT, ruleBodyOf, ruleText, STEP_RULE_PROVIDERS, toggledBody } from '../lib/stepRuleForm';
import { useLoad, usePages } from '../lib/useLoad';
import { useToast } from '../lib/useToast';

function Card({ id, title, subtitle, children }) {
  return <section className="settings-card" id={id}><div className="settings-card-head"><div><h3>{title}</h3><p>{subtitle}</p></div></div>{children}</section>;
}

function Row({ title, detail, children }) {
  return <div className="notification-option"><div><b>{title}</b><small>{detail}</small></div><div>{children}</div></div>;
}

function State({ state, what }) {
  if (state.error) return <ErrorState error={state.error} onRetry={state.reload}/>;
  return state.loading ? <Loading what={what}/> : null;
}

function General({ project, notify }) {
  const { renameProject, deleteProject } = useProjects();
  const [name, setName] = useState(project.name);
  const save = async event => {
    event.preventDefault();
    try { await renameProject(project.id, name.trim()); notify('Project renamed.'); }
    catch (error) { notify(error.message); }
  };
  const remove = async () => {
    if (window.prompt(`This deletes "${project.name}", revokes its keys and removes its data. Type the project name to confirm.`) !== project.name) return;
    try { await deleteProject(project.id); notify('Project deleted.'); }
    catch (error) { notify(error.message); }
  };
  return <Card id="general" title="General" subtitle="Project identity.">
    <form className="settings-form-grid" onSubmit={save}>
      <label className="full-field">Project name<input required maxLength={80} value={name} onChange={event => setName(event.target.value)}/><small>Stack: {label(project.workflow)}. It is fixed when the project is created.</small></label>
      <Button variant="blue" type="submit">Save name</Button>
    </form>
    <div className="credential-bottom"><span><Shield size={14}/> Deleting cannot be undone</span><button type="button" onClick={remove}>Delete project</button></div>
  </Card>;
}

function Rules({ project, env, notify }) {
  const rules = useLoad(() => api.listAlertRules({ projectId: project.id, env }), [project.id, env]);
  const toggle = async rule => {
    try { await api.setAlertRule({ projectId: project.id, env, kind: rule.kind, body: { enabled: !rule.enabled } }); rules.reload(); }
    catch (error) { notify(error.message); }
  };
  return <Card id="rules" title="Which problems send email" subtitle={`Rules for ${env}. Test alerts are off unless you turn them on.`}>
    <div className="notification-options">{rules.data?.items.map(rule => <Row key={rule.kind} title={RULE_TEXT[rule.kind] ?? label(rule.kind)}>
      <button type="button" className={`toggle-switch ${rule.enabled ? 'on' : ''}`} onClick={() => toggle(rule)} aria-label={`Toggle ${label(rule.kind)}`} aria-pressed={rule.enabled}><i/></button>
    </Row>)}</div>
    <State state={rules} what="rules"/>
  </Card>;
}

function StepRules({ project, env, notify }) {
  const rules = useLoad(() => api.listStepRules({ projectId: project.id, env }), [project.id, env]);
  const [form, setForm] = useState(EMPTY_RULE);
  const set = key => event => setForm({ ...form, [key]: event.target.value });
  const run = async (action, done) => {
    try { await action(); notify(done); rules.reload(); }
    catch (error) { notify(error.code === 'limit_reached' ? 'This environment already has the most rules allowed. Delete one first.' : error.message); }
  };
  const add = event => {
    event.preventDefault();
    let body;
    try { body = ruleBodyOf(form); } catch (error) { notify(error.message); return; }
    run(async () => { await api.putStepRule({ projectId: project.id, env, body }); setForm(EMPTY_RULE); }, 'Rule saved.');
  };
  const items = rules.data?.items ?? [];
  return <Card id="steps" title="Required steps" subtitle={`For ${env}. If a webhook answers OK but skips one of these, you get an incident.`}>
    <div className="notification-options">{items.map(rule => <Row key={rule.id} title={`${rule.provider} · ${rule.eventType}`} detail={`${rule.enabled ? ruleText(rule) : 'Off'} · ${RULE_SOURCE_TEXT[rule.source] ?? ''}`}>
      <button type="button" className={`toggle-switch ${rule.enabled ? 'on' : ''}`} onClick={() => run(() => api.putStepRule({ projectId: project.id, env, body: toggledBody(rule) }), rule.enabled ? 'Rule turned off.' : 'Rule turned on.')} aria-label={`Toggle the rule for ${rule.eventType}`} aria-pressed={rule.enabled}><i/></button>{' '}
      <Button onClick={() => { if (window.confirm('Delete this rule? A step name your handler reports can switch it on again.')) run(() => api.deleteStepRule({ projectId: project.id, ruleId: rule.id }), 'Rule deleted.'); }}>Delete</Button>
    </Row>)}</div>
    <State state={rules} what="rules"/>
    {!rules.loading && !rules.error && items.length === 0 && <Empty title="No rules yet">Rules switch on by themselves when your handler reports a step such as apply_payment. Until then, nothing is checked. You can also add one below.</Empty>}
    <form className="settings-form-grid" onSubmit={add}>
      <label>Source<select value={form.provider} onChange={set('provider')}>{STEP_RULE_PROVIDERS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
      <label>Event type<input required maxLength={100} value={form.eventType} onChange={set('eventType')} placeholder="checkout.session.completed"/><small>End with .* to cover a family, e.g. customer.subscription.*</small></label>
      <label>Required steps<input maxLength={700} value={form.steps} onChange={set('steps')} placeholder="apply_payment"/><small>All must run and succeed. Separate with commas.</small></label>
      <label>At least one of (optional)<input maxLength={700} value={form.anyOf} onChange={set('anyOf')} placeholder="grant_access, no_action_needed"/><small>For events that sometimes need no action.</small></label>
      <Button type="submit">Save rule</Button>
    </form>
  </Card>;
}

const ADDRESS_REASON = { local_host: 'Points at the machine itself (localhost)', tunnel_host: 'Points at a temporary tunnel', preview_host: 'Points at a preview or development address', plain_http: 'Uses http, not https' };
const from = deploy => (deploy && deploy !== 'unknown' ? ` · ${deploy}` : '');

function FunctionSettings({ project, env }) {
  const names = useLoad(() => api.listFunctionSettings({ projectId: project.id, env }), [project.id, env]);
  const items = names.data?.items ?? [];
  const urls = names.data?.urls ?? [];
  return <Card id="function-settings" title="Secrets your app needs" subtitle={`For ${env}. Which secrets your app said it has or is missing. Signal gets the names only, never a value.`}>
    <div className="notification-options">{items.map(item => <Row key={`${item.deployEnv ?? ''}:${item.name}`} title={item.name} detail={`${item.present ? `Reported ${formatTime(item.reportedAt)}` : `Missing since ${formatTime(item.missingSince)}`}${from(item.deployEnv)}`}><StatusBadge value={item.present ? 'Set' : 'Missing'}/></Row>)}</div>
    <State state={names} what="your function settings"/>
    {!names.loading && !names.error && items.length === 0 && <Empty title="No names reported yet">Add monitor.requireEnv() with the names your function needs, then deploy it.</Empty>}
    {urls.length > 0 && <>
      <h3>Addresses in your settings</h3>
      <div className="notification-options">{urls.map(u => <Row key={`${u.deployEnv}:${u.label}`} title={`${u.label}: ${u.host}`} detail={`${u.reason ? ADDRESS_REASON[u.reason] : `Reported ${formatTime(u.reportedAt)}`}${from(u.deployEnv)}`}><StatusBadge value={u.reason ? 'Warning' : 'Valid'}/></Row>)}</div>
      <p><small>Signal sees the host name only. It cannot read the webhook or redirect address saved at your payment or email provider: check that one there.</small></p>
    </>}
  </Card>;
}

function Redirects({ project, env, notify }) {
  const saved = useLoad(() => api.getOauthConfig({ projectId: project.id, env }), [project.id, env]);
  const [edited, setForm] = useState(null);
  const config = saved.data?.config ?? null;
  const form = edited ?? (config ? oauthFormOf(config) : EMPTY_OAUTH);
  const set = key => event => setForm({ ...form, [key]: event.target.value });
  const run = async (action, done) => {
    try { await action(); setForm(null); notify(done); saved.reload(); }
    catch (error) { notify(error.message); }
  };
  const save = event => {
    event.preventDefault();
    let body;
    try { body = oauthBodyOf(form); } catch (error) { notify(error.message); return; }
    run(() => api.putOauthConfig({ projectId: project.id, env, body }), 'Saved.');
  };
  const result = saved.data?.result ?? null;
  return <Card id="redirects" title="Sign-in redirects" subtitle={`For ${env}. Compares what you type here: Signal does not look at your sign-in provider.`}>
    <State state={saved} what="your redirect settings"/>
    {!saved.loading && !saved.error && <form className="settings-form-grid" onSubmit={save}>
      <label className="full-field">Your app’s address<input required value={form.appOrigin} onChange={set('appOrigin')} placeholder="https://yourapp.com"/></label>
      <label className="full-field">Redirect addresses registered at the provider<textarea required rows={3} value={form.redirectUris} onChange={set('redirectUris')} placeholder="https://yourapp.com/auth/callback"/><small>One per line.</small></label>
      <label className="full-field">Callback path your app uses (optional)<input value={form.callbackPath} onChange={set('callbackPath')} placeholder="/auth/callback"/></label>
      <Button variant="blue" type="submit">Save and check</Button>
    </form>}
    {result && <div className="notification-options">
      <Row title={result.consistent ? 'These settings fit your app' : 'No registered address fits your app'} detail={result.originIssue ? `Your app’s address ${OAUTH_ISSUE_LABEL[result.originIssue]}` : 'Signing in is not tested: try it yourself.'}><StatusBadge value={result.consistent ? 'Valid' : 'Warning'}/></Row>
      {result.uris.map(u => <Row key={u.uri} title={u.uri} detail={u.issues.length ? u.issues.map(i => OAUTH_ISSUE_LABEL[i]).join(' · ') : 'Fits your app'}><StatusBadge value={u.issues.length ? 'Warning' : 'Valid'}/></Row>)}
    </div>}
    {config && <div className="credential-bottom"><span>Removing this also closes its incident</span><button type="button" onClick={() => run(() => api.deleteOauthConfig({ projectId: project.id, env }), 'Removed.')}>Remove</button></div>}
  </Card>;
}

function Activity() {
  const log = usePages(cursor => api.listMyAuditLog({ query: { limit: 10, cursor } }), []);
  return <Card id="activity" title="Your activity" subtitle="Security-relevant actions on your account.">
    <div className="notification-options">{log.items.map(entry => <Row key={entry.id} title={label(entry.action.replaceAll('.', ' '))} detail={formatTime(entry.createdAt)}/>)}</div>
    <State state={log} what="activity"/>
    {log.next && <Button onClick={log.loadMore} disabled={log.loading}>Show older</Button>}
  </Card>;
}

/** Shown even with no project: leaving must always be possible. */
function Account({ notify }) {
  const { signOut } = useAuth();
  const remove = async () => {
    if (window.prompt('This deletes your account, every project and their data. It cannot be undone. Type DELETE to confirm.') !== 'DELETE') return;
    try {
      await api.deleteMe();
      await signOut();
    } catch (error) { notify(error.message); }
  };
  return <Card id="account" title="Account" subtitle="Access ends at once. Project data and the sign-in record are removed shortly after.">
    <div className="credential-bottom"><span><Shield size={14}/> Deleting cannot be undone</span><button type="button" onClick={remove}>Delete my account</button></div>
  </Card>;
}

// One section at a time, chosen by the address (#credentials, #notifications, ...), so existing links keep working.
const SECTIONS = [
  ['general', 'General'], ['credentials', 'API keys'], ['notifications', 'Alert emails'], ['rules', 'Alert rules'],
  ['steps', 'Required steps'], ['function-settings', 'Secrets'], ['redirects', 'Sign-in redirects'], ['activity', 'Activity'], ['account', 'Account'],
];

function Body({ project, env }) {
  const [toast, notify] = useToast(9000);
  const { hash } = useLocation();
  const open = SECTIONS.some(([id]) => id === hash.slice(1)) ? hash.slice(1) : 'general';
  const props = { project, env, notify };
  return <>
    <PageHeading eyebrow="PROJECT / CONFIGURATION" title="Settings" subtitle={`${project.name} · ${env} environment`}/>
    <div className="settings-layout">
      <nav className="settings-anchor" aria-label="Settings sections">{SECTIONS.map(([id, name]) => <Link key={id} to={`#${id}`} className={open === id ? 'active' : ''} aria-current={open === id ? 'page' : undefined}>{name}</Link>)}</nav>
      <div className="settings-main-column">
        {open === 'general' && <General {...props}/>}
        {open === 'credentials' && <ApiKeys {...props}/>}
        {open === 'notifications' && <AlertRecipients {...props}/>}
        {open === 'rules' && <Rules {...props}/>}
        {open === 'steps' && <StepRules {...props}/>}
        {open === 'function-settings' && <FunctionSettings {...props}/>}
        {open === 'redirects' && <Redirects {...props}/>}
        {open === 'activity' && <Activity/>}
        {open === 'account' && <Account notify={notify}/>}
      </div>
    </div>
    {toast && <div className="toast-message" role="status">{toast}</div>}
  </>;
}

export default function SettingsPage() {
  const { activeProject, loading } = useProjects();
  const [toast, notify] = useToast();
  return <>
    <ProjectGate>{(project, env) => <Body key={`${project.id}:${env}`} project={project} env={env}/>}</ProjectGate>
    {!loading && !activeProject && <div className="settings-main-column"><Account notify={notify}/></div>}
    {toast && <div className="toast-message" role="status">{toast}</div>}
  </>;
}
