import React from 'react';
import { ArrowUpRight, Copy, Check } from 'lucide-react';

export function BrandMark({ light = false }) {
  return <div className={`brand-mark ${light ? 'brand-mark-light' : ''}`} aria-label="Signal">
    <svg viewBox="0 0 32 32" role="img"><path d="M4 9.5h9.2a4.7 4.7 0 0 1 4.7 4.7v3.6a4.7 4.7 0 0 0 4.7 4.7H28"/><path d="M4 22.5h5.5a4.2 4.2 0 0 0 4.2-4.2v-4.6a4.2 4.2 0 0 1 4.2-4.2H28"/><circle cx="4" cy="9.5" r="2"/><circle cx="28" cy="22.5" r="2"/></svg>
    <span>signal</span>
  </div>;
}

export function StatusBadge({ value }) {
  const v = String(value || '').toLowerCase();
  const kind = ['processed', 'operational', 'resolved', 'valid', 'connected', 'set'].includes(v) ? 'success' : ['failed', 'critical', 'degraded', 'invalid', 'missing'].includes(v) ? 'danger' : ['duplicate', 'warning', 'monitoring', 'queued', 'pending'].includes(v) ? 'warning' : 'neutral';
  return <span className={`status-badge ${kind}`}><i />{value}</span>;
}

export function Eyebrow({ children }) { return <div className="eyebrow">{children}</div>; }

export function PageHeading({ eyebrow, title, subtitle, actions }) {
  return <div className="page-heading">
    <div><Eyebrow>{eyebrow}</Eyebrow><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    {actions && <div className="heading-actions">{actions}</div>}
  </div>;
}

export function Button({ children, variant = 'secondary', className = '', ...props }) {
  return <button type={props.type || 'button'} className={`button button-${variant} ${className}`} {...props}>{children}</button>;
}

export function Modal({ title, subtitle, onClose, children }) {
  return <div className="modal-backdrop" onMouseDown={e => e.target === e.currentTarget && onClose?.()}>
    <section className="modal-card" role="dialog" aria-modal="true" aria-label={title}>
      <header><div><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div><button className="close-button" onClick={onClose}>×</button></header>
      {children}
    </section>
  </div>;
}

export function CopyButton({ text, label = 'Copy' }) {
  const [copied, setCopied] = React.useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); } catch { /* clipboard can be unavailable in preview */ }
    setCopied(true); window.setTimeout(() => setCopied(false), 1400);
  };
  return <button className="copy-button" onClick={copy}>{copied ? <Check size={13}/> : <Copy size={13}/>} {copied ? 'Copied' : label}</button>;
}

export function SectionLabel({ children, meta }) { return <div className="section-label"><span>{children}</span>{meta && <small>{meta}</small>}</div>; }

export function ProviderMark({ name, size = 'md' }) {
  const config = { Stripe: ['S', '#635bff'], Supabase: ['S', '#3ecf8e'], Resend: ['R', '#171717'], GitHub: ['⌘', '#202124'], Vercel: ['▲', '#151515'], 'Custom webhook': ['{}', '#2455d6'] };
  const [mark, color] = config[name] || [name?.slice(0, 1) || '?', '#2455d6'];
  return <span className={`provider-mark provider-${name?.toLowerCase().replace(/[^a-z]/g, '')} ${size}`} style={{ '--provider-color': color }}>{mark}</span>;
}

export function LinkOut({ children }) { return <span className="link-out">{children}<ArrowUpRight size={12}/></span>; }
