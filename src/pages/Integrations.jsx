import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Webhook } from 'lucide-react';
import ProjectGate from '../components/console/ProjectGate';
import { ErrorState } from '../components/console/States';
import { PageHeading, ProviderMark, StatusBadge } from '../components/UI';
import { api } from '../lib/api';
import { ago } from '../lib/format';
import { useLoad } from '../lib/useLoad';

const PROVIDERS = [
  { id: 'stripe', name: 'Stripe', text: 'Payment webhooks: signature result, handler outcome, duplicates and database steps.' },
  { id: 'resend', name: 'Resend', text: 'Email events: whether your app processed what the provider sent.' },
  { id: 'github', name: 'GitHub', text: 'Repository webhooks. GitHub does not redeliver failures on its own.' },
];

/** Status comes from what was actually received, never from a switch in this dashboard. */
function ProviderCard({ project, env, provider }) {
  const latest = useLoad(() => api.listDeliveries({ projectId: project.id, env, query: { provider: provider.id, limit: 1 } }), [project.id, env, provider.id]);
  const last = latest.data?.items[0];
  return <article className="integration-card">
    <div className="integration-card-top"><ProviderMark name={provider.name}/><StatusBadge value={last ? 'Connected' : latest.loading ? 'Checking' : 'Not connected'}/></div>
    <h3>{provider.name}</h3><p>{provider.text}</p>
    {latest.error && <ErrorState error={latest.error} onRetry={latest.reload}/>}
    <div className="integration-card-meta"><span>Webhooks</span><span>{last ? `Last event ${ago(last.receivedAt)}` : 'No events received'}</span></div>
    <div className="integration-card-actions"><Link className="button button-secondary" to={`/app/projects/${project.id}/setup`}>Setup guide <ArrowUpRight size={12}/></Link></div>
  </article>;
}

export default function Integrations() {
  return <ProjectGate>{(project, env) => <>
    <PageHeading eyebrow={`SETUP / ${env.toUpperCase()}`} title="Integrations" subtitle="The services whose webhooks your app reports on."/>
    <div className="integration-callout"><div className="integration-callout-icon"><Webhook size={18}/></div><div><b>One SDK file for every provider.</b><p>Your app keeps verifying signatures and running its logic; the SDK reports what happened. Other sources report as custom:your-name.</p></div></div>
    <div className="integration-grid">{PROVIDERS.map(provider => <ProviderCard key={`${project.id}:${env}:${provider.id}`} project={project} env={env} provider={provider}/>)}</div>
  </>}</ProjectGate>;
}
