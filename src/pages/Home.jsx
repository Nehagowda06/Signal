import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Check, ChevronRight, CirclePlay, Command, GitBranch, Github, Globe2, MoveUpRight, ShieldCheck, Zap } from 'lucide-react';
import { BrandMark, Eyebrow } from '../components/UI';
import LogoCarousel from '../components/LogoCarousel';
import { ecosystemLogos } from '../config/marketingIntegrations';
import MarketingHeader from '../components/MarketingHeader';
import { useAuth } from '../context/AppContext';


function HeroFlow() {
  return <div className="hero-flow-frame">
    <div className="flow-frame-top"><span><i className="live-dot"/> LIVE FLOW · PRODUCTION</span><span className="mono">PROJECT / ACME_01</span></div>
    <svg className="flow-wires" viewBox="0 0 760 390" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="wireBlue" x1="0" x2="1"><stop offset="0" stopColor="#b6c9ff"/><stop offset=".55" stopColor="#2455d6"/><stop offset="1" stopColor="#b6c9ff"/></linearGradient></defs>
      <path className="wire wire-a" d="M158 82 C255 82 238 170 333 170"/><path className="wire wire-b" d="M158 190 H333"/><path className="wire wire-c" d="M158 298 C255 298 238 218 333 218"/>
      <path className="wire wire-d" d="M438 194 C530 194 513 109 612 109"/><path className="wire wire-e" d="M438 194 H612"/><path className="wire wire-f" d="M438 194 C530 194 513 279 612 279"/>
      <circle className="wire-pulse pulse-one" r="4"><animateMotion dur="3.8s" repeatCount="indefinite" path="M158 190 H333 C438 194 513 194 612 194"/></circle>
      <circle className="wire-pulse pulse-two" r="3"><animateMotion dur="5.1s" repeatCount="indefinite" path="M158 82 C255 82 238 170 333 170 H438 C530 170 513 109 612 109"/></circle>
      <circle className="wire-pulse pulse-three" r="3"><animateMotion dur="4.4s" repeatCount="indefinite" path="M158 298 C255 298 238 218 333 218 H438 C530 218 513 279 612 279"/></circle>
    </svg>
    <div className="flow-col flow-sources">
      <div className="flow-node source-node"><span className="flow-logo stripe-logo">S</span><span><b>Stripe</b><small>Payment events</small></span><i className="node-ok"/></div>
      <div className="flow-node source-node"><span className="flow-logo supa-logo">◒</span><span><b>Supabase</b><small>Edge Function</small></span><i className="node-ok"/></div>
      <div className="flow-node source-node"><span className="flow-logo resend-logo">R</span><span><b>Resend</b><small>Email callbacks</small></span><i className="node-ok"/></div>
    </div>
    <div className="flow-core"><div className="core-orbit orbit-one"/><div className="core-orbit orbit-two"/><div className="core-mark"><svg viewBox="0 0 32 32"><path d="M4 9.5h9.2a4.7 4.7 0 0 1 4.7 4.7v3.6a4.7 4.7 0 0 0 4.7 4.7H28"/><path d="M4 22.5h5.5a4.2 4.2 0 0 0 4.2-4.2v-4.6a4.2 4.2 0 0 1 4.2-4.2H28"/></svg></div><b>Signal</b><small>observe · verify · alert</small><div className="core-live"><i/> COLLECTING</div></div>
    <div className="flow-col flow-destinations">
      <div className="flow-node destination-node"><span className="destination-icon"><GitBranch size={16}/></span><span><b>Your application</b><small>Handler outcome</small></span><i className="node-ok"/></div>
      <div className="flow-node destination-node"><span className="destination-icon"><Globe2 size={16}/></span><span><b>API endpoints</b><small>Health + latency</small></span><i className="node-warn"/></div>
      <div className="flow-node destination-node"><span className="destination-icon"><ShieldCheck size={16}/></span><span><b>Incident feed</b><small>Actionable alerts</small></span><i className="node-ok"/></div>
    </div>
    <div className="flow-caption flow-caption-left">EVENT SOURCES</div><div className="flow-caption flow-caption-right">SIGNALS THAT MATTER</div>
    <div className="hero-float-card"><span className="float-card-icon"><Check size={13}/></span><span><b>checkout.session.completed</b><small>processed in 182 ms</small></span><em>200</em></div>
  </div>;
}

function TinyChart() {
  const bars = [22, 31, 26, 38, 28, 43, 35, 51, 43, 60, 39, 53, 67, 45, 57, 72, 55, 62, 49, 76, 64, 51, 71, 58, 82, 66, 75, 59, 86, 72, 63, 79, 68, 91, 75, 84];
  return <div className="tiny-chart">{bars.map((v, i) => <span key={i} style={{ height: `${v}%`, animationDelay: `${i * 18}ms` }} className={i === 21 || i === 22 ? 'chart-bar bad' : 'chart-bar'}/>)}</div>;
}

export default function Home() {
  const { user } = useAuth();
  const workspacePath = user ? '/app/projects' : '/auth/sign-up';
  return <div className="marketing-page">
    <MarketingHeader/>
    <main>
      <section className="hero-section">
        <div className="hero-copy"><Eyebrow><span className="eyebrow-square"/> INTEGRATION RELIABILITY MONITORING</Eyebrow><h1>Your integrations<br/>should work <span>as hard</span><br/>as your app.</h1><p>Know when a webhook was received, whether your app actually processed it, and when an API starts drifting. All in one view.</p><div className="hero-actions"><Link to={workspacePath} className="button button-blue button-large">{user ? "Open workspace" : "Get started"} <ArrowRight size={16}/></Link><Link to="/how-it-works" className="hero-secondary"><CirclePlay size={16}/> See how it works</Link></div><div className="hero-proof"><div className="proof-avatars"><b>N</b><b>A</b><b>+</b></div><span>Made for small teams shipping<br/>real software, fast.</span></div></div>
        <div className="hero-visual"><HeroFlow/></div>
      </section>

      <section className="logo-strip" id="integrations" aria-label="Supported tools"><span>BUILT AROUND THE TOOLS YOU ALREADY USE</span><LogoCarousel logos={ecosystemLogos}/></section>

      <section className="manifesto-section" id="platform"><div className="manifesto-left"><Eyebrow>THE BLIND SPOT</Eyebrow><h2>A green status code<br/>doesn't mean the job<br/><span>got done.</span></h2></div><div className="manifesto-right"><p className="manifesto-lead">Your endpoint can return 200 while a subscription never updates, a database write quietly fails, or a duplicate event slips through.</p><p>Traditional uptime checks stop at the front door. Signal follows the integration into your app and records the outcome your team actually cares about.</p><a href="#how-it-works" className="text-link">See what Signal watches <ArrowUpRight size={14}/></a></div></section>

      <section className="features-section" id="how-it-works"><div className="features-head"><div><Eyebrow>ONE CLEAR PICTURE</Eyebrow><h2>Know what happened.<br/><span>Not what you hope happened.</span></h2></div><p>Three layers of visibility.<br/>No observability maze.</p></div>
        <div className="feature-grid">
          <article className="feature-card feature-card-large"><div className="feature-card-top"><span>01 / WEBHOOK OUTCOMES</span><WebhookIcon/></div><div className="feature-visual webhook-mini"><div className="mini-route"><span>Stripe</span><i/><b>POST</b><i/><span className="mini-destination">your handler</span></div><div className="mini-steps"><div className="mini-step done"><Check size={12}/><span>Received</span><small>14:38:12.044</small></div><div className="mini-step done"><Check size={12}/><span>Signature valid</span><small>14:38:12.051</small></div><div className="mini-step done"><Check size={12}/><span>Handler processed</span><small>182 ms</small></div></div></div><h3>See past the 200.</h3><p>Track signature results, duplicate IDs, handler outcomes, processing time and sanitized errors.</p></article>
          <article className="feature-card"><div className="feature-card-top"><span>02 / API HEALTH</span><Globe2 size={18}/></div><div className="feature-visual api-mini"><div className="api-mini-header"><span>api.acme.studio</span><b>200 OK</b></div><TinyChart/><div className="api-mini-foot"><span>LATENCY</span><strong>142 <small>ms</small></strong><em>↗ 8.2%</em></div></div><h3>Catch the slow drift.</h3><p>Schedule checks for status, response time and expected JSON values.</p></article>
          <article className="feature-card"><div className="feature-card-top"><span>03 / EARLY SIGNALS</span><Zap size={18}/></div><div className="feature-visual incident-mini"><div className="incident-mini-row"><i className="incident-pip red"/><span>subscription update failed</span><b>NEW</b></div><div className="incident-mini-row"><i className="incident-pip amber"/><span>billing API above threshold</span><small>4 min</small></div><div className="incident-mini-row"><i className="incident-pip green"/><span>email callback recovered</span><small>12 min</small></div><div className="incident-mini-footer"><span>INCIDENTS THIS DAY</span><strong>02</strong></div></div><h3>Find the failure sooner.</h3><p>Group meaningful failures and send email alerts with enough context to act.</p></article>
        </div>
      </section>

      <section className="dark-proof-section"><div className="dark-proof-copy"><Eyebrow>PRODUCTION, WITH CONTEXT</Eyebrow><h2>One event.<br/>A complete story.</h2><p>Follow the signal from the provider to the handler outcome. Understand what worked, what didn't, and where to look next.</p><Link to="/app/events" className="dark-link">Inspect an event <ArrowUpRight size={14}/></Link></div><div className="dark-console-card"><div className="dark-console-top"><span><i/> EVENT TRACE</span><small>evt_8f2a90 · STRIPE</small></div><div className="dark-trace-title"><div><b>invoice.payment_failed</b><small>Received 14:32:48.101 UTC</small></div><em>FAILED · 500</em></div><div className="dark-trace-line"><div className="trace-dot success"><Check size={11}/></div><div><b>Webhook received</b><small>Request captured · 42 KB metadata</small></div><time>14:32:48.101</time></div><div className="dark-trace-line"><div className="trace-dot success"><Check size={11}/></div><div><b>Signature verified</b><small>Application-reported result · valid</small></div><time>14:32:48.112</time></div><div className="dark-trace-line failed"><div className="trace-dot failed-dot">!</div><div><b>Handler failed</b><small>Customer lookup returned no record</small></div><time>14:32:49.341</time></div><div className="dark-trace-code"><span>OBSERVED ERROR</span><code>CustomerRecordNotFound: cus_92bc...</code></div><div className="dark-console-foot"><span><i/> TELEMETRY ACTIVE</span><span>VIEW EVENT DETAILS ↗</span></div></div></section>

      <section className="cta-section"><div><Eyebrow>MAKE THE NEXT FAILURE OBVIOUS</Eyebrow><h2>Ship the feature.<br/><span>Keep the integrations honest.</span></h2></div><Link to={workspacePath} className="button button-blue button-large">{user ? "Open Signal workspace" : "Get started"} <ArrowRight size={16}/></Link><div className="cta-decoration">S</div></section>
    </main>
    <footer className="marketing-footer"><div className="marketing-footer-brand"><BrandMark/><p>Integration reliability for the software you ship.</p><small>Observe the event. Verify the outcome.</small></div><div className="marketing-footer-column"><b>PRODUCT</b><Link to="/platform">Platform</Link><Link to="/how-it-works">How it works</Link><Link to="/integrations">Integrations</Link></div><div className="marketing-footer-column"><b>RESOURCES</b><Link to="/docs">Documentation</Link><Link to={workspacePath}>Workspace</Link></div><div className="marketing-footer-column"><b>WORKFLOWS</b><span>Supabase</span><span>Vercel</span><span>Custom backend</span></div><div className="marketing-footer-bottom"><span>© 2026 Signal. Built for better-connected software.</span><span>Webhook outcomes · API health · Production readiness</span></div></footer>
  </div>;
}

function WebhookIcon() { return <svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4 7h6a3 3 0 0 1 3 3v4a3 3 0 0 0 3 3h4M4 17h3a3 3 0 0 0 3-3v-4a3 3 0 0 1 3-3h7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/><circle cx="4" cy="7" r="1.6" fill="currentColor"/><circle cx="20" cy="17" r="1.6" fill="currentColor"/></svg>; }
