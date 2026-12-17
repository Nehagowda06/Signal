import React from 'react';
import { ArrowRight, ArrowUpRight, Check, CircleDot, GitBranch, Globe2, ShieldCheck, Webhook, Zap } from 'lucide-react';
import { Link } from 'react-router-dom';
import MarketingHeader from '../components/MarketingHeader';
import { Eyebrow, BrandMark } from '../components/UI';
import BrandLogo from '../components/BrandLogo';
import { supportedWorkflows, workflowLogoNames } from '../config/marketingIntegrations';

const pageContent = {
  platform: {
    eyebrow: 'THE SIGNAL PLATFORM',
    title: <>Reliability that follows<br/><span>the work inside your app.</span></>,
    intro: 'A webhook can arrive successfully and still leave your application in the wrong state. Signal checks the outcome, not just the HTTP response.',
    kind: 'platform'
  },
  process: {
    eyebrow: 'A SMALLER SETUP SURFACE',
    title: <>From first connection<br/><span>to useful evidence.</span></>,
    intro: 'Connect the stack you already use, add lightweight instrumentation, then verify that real events and endpoint checks reach Signal.',
    kind: 'process'
  },
  integrations: {
    eyebrow: 'WORKS WITH YOUR STACK',
    title: <>Start with the tools<br/><span>already in your project.</span></>,
    intro: 'Three guided setup paths for the way AI-built applications are actually assembled. Choose the stack that most closely matches your project.',
    kind: 'integrations'
  },
  docs: {
    eyebrow: 'DOCUMENTATION',
    title: <>Understand the signal.<br/><span>Then connect your app.</span></>,
    intro: 'Full reference pages are not written yet. Until then, everything needed to connect an app is inside the dashboard: guided setup, ready-made code for your stack and a troubleshooting guide.',
    kind: 'docs'
  }
};

const floatingIntegrationLogos = [
  { id: 'stripe', kind: 'stripe', name: 'Stripe', left: '16%', top: '18%', scale: 1.44, floatName: 'floatDriftA', duration: '5.4s', delay: '-0.8s' },
  { id: 'supabase', kind: 'supabase', name: 'Supabase', left: '80%', top: '15%', scale: 1.22, floatName: 'floatDriftB', duration: '6.2s', delay: '-2.3s' },
  { id: 'resend', kind: 'resend', name: 'Resend', left: '50%', top: '48%', scale: 1.32, floatName: 'floatDriftC', duration: '5.8s', delay: '-1.5s' },
  { id: 'github', kind: 'github', name: 'GitHub', left: '15%', top: '76%', scale: 1.06, floatName: 'floatDriftB', duration: '6.5s', delay: '-3.7s' },
  { id: 'vercel', kind: 'vercel', name: 'Vercel', left: '83%', top: '73%', scale: 1.38, floatName: 'floatDriftA', duration: '5.9s', delay: '-4.1s' },
  { id: 'custom', kind: 'custom', name: 'Custom backend', left: '49%', top: '86%', scale: 1.04, floatName: 'floatDriftC', duration: '6.8s', delay: '-2.9s' },
];

function PageVisual({ kind }) {
  if (kind === 'platform') return <div className="subpage-platform-visual"><div className="subpage-platform-node node-source"><span>STRIPE</span><b>Event received</b><small>checkout.session.completed</small></div><div className="subpage-platform-line"/><div className="subpage-platform-core"><BrandMark/><span>VERIFY OUTCOME</span><b><Check size={14}/> Processed</b></div><div className="subpage-platform-line"/><div className="subpage-platform-node node-result"><span>YOUR APP</span><b>Database updated</b><small>Handler step confirmed</small></div></div>;
  if (kind === 'process') return <div className="subpage-process-visual"><div><span>01</span><Webhook size={19}/><b>Connect</b><small>Choose your stack</small></div><i/><div><span>02</span><GitBranch size={19}/><b>Instrument</b><small>Copy the setup snippet</small></div><i/><div><span>03</span><ShieldCheck size={19}/><b>Verify</b><small>Receive a test event</small></div></div>;
  if (kind === 'integrations') return <div className="subpage-integrations-visual" aria-label="Supported integrations">{floatingIntegrationLogos.map(item => <div key={item.id} className="integration-float-slot" style={{ '--x': item.left, '--y': item.top }}><div className="integration-float-bob" style={{ animationName: item.floatName, animationDuration: item.duration, animationDelay: item.delay }}><div className="integration-float-logo" style={{ '--logo-scale': item.scale }}><BrandLogo kind={item.kind} name={item.name}/></div></div></div>)}</div>;
  return <div className="subpage-docs-visual"><div className="docs-visual-header"><span/><span/><span/> <b>signal / docs</b></div><div className="docs-visual-body"><aside><i/><i/><i/><i/></aside><div><span>QUICKSTART / NODE</span><b>Instrument a webhook handler</b><div/><div/><div/><div className="docs-code-line"/></div></div></div>;
}

function ContentBlocks({ kind }) {
  if (kind === 'integrations') return <div className="workflow-directory">{supportedWorkflows.map(workflow => <article className="workflow-directory-card" key={workflow.id}><div className="workflow-directory-top"><span>PATH {workflow.number}</span><span>SUPPORTED WORKFLOW</span></div><h2>{workflow.title}</h2><p className="workflow-directory-description">{workflow.description}</p><div className="workflow-builder-list"><small>COMMON BUILDERS</small>{workflow.builders.map(builder => <span key={builder}>{builder}</span>)}</div><div className="workflow-logo-list"><small>STACK</small>{workflow.logoKinds.map(kind => <BrandLogo key={kind} kind={kind} name={workflowLogoNames[kind] || kind}/>) }{workflow.id === 'custom' && <BrandLogo kind="custom" name="External APIs"/>}</div><div className="workflow-coverage"><small>WHAT SIGNAL HELPS CHECK</small>{workflow.coverage.map(item => <span key={item}><Check size={13}/>{item}</span>)}</div><Link to="/auth/sign-up" className="workflow-directory-link">Start with this workflow <ArrowRight size={14}/></Link></article>)}</div>;
  const blocks = kind === 'platform' ? [
    { icon: Webhook, title: 'Webhook outcomes', text: 'Capture receipt, signature result, handler steps, duplicate handling and final processing outcome.' },
    { icon: Globe2, title: 'API health checks', text: 'Check public endpoints for status, latency and expected JSON values on a schedule.' },
    { icon: Zap, title: 'Actionable incidents', text: 'Turn meaningful failures into plain-English explanations and practical next steps.' }
  ] : kind === 'process' ? [
    { icon: CircleDot, title: 'Choose a workflow', text: 'Select Supabase, Vercel or a custom backend based on your actual stack.' },
    { icon: GitBranch, title: 'Install with guidance', text: 'Use a small code snippet or a prompt you can hand to your AI coding tool.' },
    { icon: ShieldCheck, title: 'Verify the connection', text: 'Send a synthetic test event and confirm that monitoring receives it.' }
  ] : [
    { icon: GitBranch, title: 'Guided setup', text: 'Create a project and follow four steps: pick your stack, add one key and one prompt for your AI builder, send a test, run a health check.' },
    { icon: ShieldCheck, title: 'The SDK', text: 'A small package, @signal-sdk/monitor, reports what happens inside your handler. Setup gives you the exact code for your stack.' },
    { icon: Zap, title: 'Troubleshooting', text: 'Signed in, the Troubleshooting page lists common webhook and deployment problems and shows what Signal has recorded about each.' }
  ];
  return <div className={`subpage-content-grid subpage-${kind}-grid`}>{blocks.map((block, index) => <article key={block.title}><span className="subpage-block-index">0{index + 1}</span><block.icon size={19}/><h2>{block.title}</h2><p>{block.text}</p></article>)}</div>;
}

export default function MarketingSubpage({ page = 'platform' }) {
  const content = pageContent[page];
  return <div className="marketing-page marketing-subpage">
    <MarketingHeader/>
    <main>
      <section className={`subpage-hero subpage-hero-${content.kind}`}>
        <div className="subpage-hero-copy"><Eyebrow>{content.eyebrow}</Eyebrow><h1>{content.title}</h1><p>{content.intro}</p><div className="subpage-actions"><Link to="/auth/sign-up" className="button button-blue button-large">Get started <ArrowRight size={15}/></Link><Link to="/app/projects" className="subpage-secondary">Open workspace <ArrowUpRight size={14}/></Link></div></div>
        <PageVisual kind={content.kind}/>
        <div className="subpage-hero-index">SIGNAL / {content.kind.toUpperCase()} <span>01 — 04</span></div>
      </section>
      <section className="subpage-content-section"><div className="subpage-section-heading"><Eyebrow>{page === 'integrations' ? 'THREE WAYS TO CONNECT' : 'BUILT FOR REAL APPLICATIONS'}</Eyebrow><h2>{page === 'docs' ? 'Connect your app in four steps.' : page === 'integrations' ? 'Choose the path that matches your stack.' : 'A clearer view of what actually happened.'}</h2></div><ContentBlocks kind={content.kind}/></section>
      <section className="subpage-bottom-cta"><div><Eyebrow>START WITH YOUR PROJECT</Eyebrow><h2>Make reliability part<br/>of the build, not an afterthought.</h2></div><Link to="/auth/sign-up" className="button button-blue button-large">Get started <ArrowRight size={15}/></Link></section>
    </main>
    <footer className="marketing-footer"><div className="marketing-footer-brand"><BrandMark/><p>Integration reliability for the software you ship.</p><small>Observe the event. Verify the outcome.</small></div><div className="marketing-footer-column"><b>PRODUCT</b><Link to="/platform">Platform</Link><Link to="/how-it-works">How it works</Link><Link to="/integrations">Integrations</Link></div><div className="marketing-footer-column"><b>RESOURCES</b><Link to="/docs">Documentation</Link><Link to="/app/projects">Workspace</Link></div><div className="marketing-footer-column"><b>WORKFLOWS</b><span>Supabase</span><span>Vercel</span><span>Custom backend</span></div><div className="marketing-footer-bottom"><span>© 2026 Signal. Built for better-connected software.</span><span>Webhook outcomes · API health · Production readiness</span></div></footer>
  </div>;
}
