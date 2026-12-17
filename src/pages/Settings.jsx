import React, { useState } from 'react';
import { Copy, KeyRound, Shield } from 'lucide-react';
import ProjectGate from '../components/console/ProjectGate';
import { Empty, ErrorState, Loading } from '../components/console/States';
import { Button, PageHeading, StatusBadge } from '../components/UI';
import { useAuth, useProjects } from '../context/AppContext';
import { api } from '../lib/api';
import { ADDED, alertErrorText, hasConfirmedRecipient, NO_CONFIRMED, RESENT, TEST_QUEUED } from '../lib/alertMessages';
import { formatTime, label, RULE_TEXT } from '../lib/format';
import { EMPTY_RULE, RULE_SOURCE_TEXT, ruleBodyOf, ruleText, STEP_RULE_PROVIDERS, toggledBody } from '../lib/stepRuleForm';
import { useLoad, usePages } from '../lib/useLoad';
import { useToast } from '../lib/useToast';

function Card({ id, number, title, subtitle, children }) {
  return <section className="settings-card" id={id}><div className="settings-card-head"><div><h3>{title}</h3><p>{subtitle}</p></div><span className="settings-card-number">{number}</span></div>{children}</section>;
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
  return <Card id="general" number="01" title="General" subtitle="Project identity.">
    <form className="settings-form-grid" onSubmit={save}>
      <label className="full-field">Project name<input required maxLength={80} value={name} onChange={event => setName(event.target.value)}/><small>Stack: {label(project.workflow)}. It is fixed when the project is created.</small></label>
      <Button variant="blue" type="submit">Save name</Button>
    </form>
    <div className="credential-bottom"><span><Shield size={14}/> Deleting cannot be undone</span><button type="button" onClick={remove}>Delete project</button></div>
  </Card>;
}

function Keys({ project, env, notify }) {
  const keys = usePages(cursor => api.listApiKeys({ projectId: project.id, env, query: { limit: 10, cursor } }), [project.id, env]);
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const create = async event => {
    event.preventDefault();
    try {
      const created = await api.createApiKey({ projectId: project.id, env, body: { label: name.trim() } });
      setSecret(created.secret); setName(''); keys.reload();
    } catch (error) { notify(error.code === 'limit_reached' ? 'Two keys are already active. Revoke one first.' : error.message); }
  };
  const revoke = async key => {
    if (!window.confirm(`Revoke "${key.label}"? Apps using it stop reporting immediately.`)) return;
    try { await api.revokeApiKey({ projectId: project.id, env, keyId: key.id }); notify('Key revoked.'); keys.reload(); }
    catch (error) { notify(error.message); }
  };
  const copy = () => navigator.clipboard.writeText(secret).then(() => notify('Key copied.'), () => notify('Select the key and copy it.'));
  return <Card id="credentials" number="02" title="App keys" subtitle={`Keys for the ${env} environment. Two can be active, so you can rotate without downtime.`}>
    <div className="api-key-card">
      <div className="api-key-label"><KeyRound size={14}/> {env.toUpperCase()} KEYS</div>
      {secret && <><div className="api-key-value"><code>{secret}</code><button type="button" onClick={copy} aria-label="Copy new API key"><Copy size={15}/></button></div><p>Copy it now: it is not shown again.</p></>}
      <p>Your app uses this key to send reports to Signal. Keep it in your server secrets, never in the website code or a screenshot.</p>
    </div>
    <div className="notification-options">{keys.items.map(key => <Row key={key.id} title={`${key.label} · ${key.prefix}…`} detail={key.revokedAt ? `Revoked ${formatTime(key.revokedAt)}` : `Created ${formatTime(key.createdAt)} · last used ${key.lastUsedAt ? formatTime(key.lastUsedAt) : 'never'}`}>
      {key.revokedAt ? <StatusBadge value="Revoked"/> : <Button onClick={() => revoke(key)}>Revoke</Button>}
    </Row>)}</div>
    <State state={keys} what="keys"/>
    {keys.next && <Button onClick={keys.loadMore} disabled={keys.loading}>Show older keys</Button>}
    <form className="settings-form-grid" onSubmit={create}><label>New key label<input required maxLength={60} value={name} onChange={event => setName(event.target.value)} placeholder="e.g. production server"/></label><Button type="submit">Create {env} key</Button></form>
  </Card>;
}

function Recipients({ project, env, notify }) {
  const list = usePages(cursor => api.listAlertRecipients({ projectId: project.id, query: { limit: 25, cursor } }), [project.id]);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  // One request at a time: repeated clicks used up the per-minute limit and hid the real result.
  const run = async (action, done) => {
    if (busy) return;
    setBusy(true);
    try { await action(); notify(done); list.reload(); }
    catch (error) { notify(alertErrorText(error)); }
    finally { setBusy(false); }
  };
  const add = event => {
    event.preventDefault();
    run(async () => { await api.addAlertRecipient({ projectId: project.id, body: { email: email.trim() } }); setEmail(''); }, ADDED);
  };
  return <Card id="notifications" number="03" title="Alert recipients" subtitle="Each address confirms by email before anything is sent to it.">
    <div className="notification-options">{list.items.map(item => <Row key={item.id} title={item.email} detail={item.suppressed ? 'Blocked after a bounce or complaint' : item.status === 'verified' ? 'Confirmed' : item.status === 'muted' ? 'Muted from an alert email' : 'Waiting for confirmation'}>
      {item.status === 'pending' && <Button disabled={busy} onClick={() => run(() => api.resendAlertVerification({ projectId: project.id, recipientId: item.id }), RESENT)}>Resend</Button>}{' '}
      <Button disabled={busy} onClick={() => run(() => api.removeAlertRecipient({ projectId: project.id, recipientId: item.id }), 'Recipient removed.')}>Remove</Button>
    </Row>)}</div>
    <State state={list} what="recipients"/>
    {!list.loading && !list.error && list.items.length === 0 && <Empty title="No recipients yet">Alerts are not sent until one address is confirmed.</Empty>}
    {list.next && <Button onClick={list.loadMore} disabled={list.loading}>Show more</Button>}
    <form className="settings-form-grid" onSubmit={add}><label>Email address<input type="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} placeholder="alerts@yourcompany.com"/></label><Button type="submit" disabled={busy}>{busy ? 'Working…' : 'Add recipient'}</Button></form>
    <Button disabled={busy} onClick={() => (hasConfirmedRecipient(list.items) ? run(() => api.sendTestAlert({ projectId: project.id, env }), TEST_QUEUED) : notify(NO_CONFIRMED))}>Send a test alert</Button>
  </Card>;
}

function Rules({ project, env, notify }) {
  const rules = useLoad(() => api.listAlertRules({ projectId: project.id, env }), [project.id, env]);
  const toggle = async rule => {
    try { await api.setAlertRule({ projectId: project.id, env, kind: rule.kind, body: { enabled: !rule.enabled } }); rules.reload(); }
    catch (error) { notify(error.message); }
  };
  return <Card id="rules" number="04" title="Which problems send email" subtitle={`Rules for ${env}. Test alerts are off unless you turn them on.`}>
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
  return <Card id="steps" number="05" title="Required steps" subtitle={`For ${env}. If a webhook answers OK but skips one of these, you get an incident.`}>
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

function FunctionSettings({ project, env }) {
  const names = useLoad(() => api.listFunctionSettings({ projectId: project.id, env }), [project.id, env]);
  const items = names.data?.items ?? [];
  return <Card id="function-settings" number="06" title="Secrets your app needs" subtitle={`For ${env}. Which secrets your app said it has or is missing. Signal gets the names only, never a value.`}>
    <div className="notification-options">{items.map(item => <Row key={item.name} title={item.name} detail={item.present ? `Reported ${formatTime(item.reportedAt)}` : `Missing since ${formatTime(item.missingSince)}`}><StatusBadge value={item.present ? 'Set' : 'Missing'}/></Row>)}</div>
    <State state={names} what="your function settings"/>
    {!names.loading && !names.error && items.length === 0 && <Empty title="No names reported yet">Add monitor.requireEnv() with the names your function needs, then deploy it.</Empty>}
  </Card>;
}

function Activity() {
  const log = usePages(cursor => api.listMyAuditLog({ query: { limit: 10, cursor } }), []);
  return <Card id="activity" number="07" title="Your activity" subtitle="Security-relevant actions on your account.">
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
  return <Card id="account" number="08" title="Account" subtitle="Access ends at once. Project data and the sign-in record are removed shortly after.">
    <div className="credential-bottom"><span><Shield size={14}/> Deleting cannot be undone</span><button type="button" onClick={remove}>Delete my account</button></div>
  </Card>;
}

function Body({ project, env }) {
  const [toast, notify] = useToast(9000);
  return <>
    <PageHeading eyebrow="PROJECT / CONFIGURATION" title="Settings" subtitle={`${project.name} · credentials are only shown once, when created.`}/>
    <div className="settings-layout">
      <aside className="settings-anchor"><a className="active" href="#general">General</a><a href="#credentials">App keys</a><a href="#notifications">Recipients</a><a href="#rules">Alert rules</a><a href="#steps">Required steps</a><a href="#function-settings">Secrets</a><a href="#activity">Activity</a><a href="#account">Account</a></aside>
      <div className="settings-main-column">
        <General project={project} notify={notify}/>
        <Keys project={project} env={env} notify={notify}/>
        <Recipients project={project} env={env} notify={notify}/>
        <Rules project={project} env={env} notify={notify}/>
        <StepRules project={project} env={env} notify={notify}/>
        <FunctionSettings project={project} env={env}/>
        <Activity/>
        <Account notify={notify}/>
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
