import React from 'react';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandMark } from './UI';

/** The frame every sign-in screen shares. */
export default function AuthShell({ title, lead, children }) {
  return <main className="auth-page">
    <div className="auth-topline"><Link to="/" aria-label="Back to home"><BrandMark/></Link><Link to="/" className="auth-back"><ArrowLeft size={14}/> Back to site</Link></div>
    <section className="auth-card">
      <div className="auth-card-mark"><ShieldCheck size={19}/></div>
      <span className="eyebrow">SIGNAL WORKSPACE</span>
      <h1>{title}</h1>
      <p>{lead}</p>
      {children}
      <small className="auth-footnote">Passwords are handled by Supabase Auth. Signal never stores them.</small>
    </section>
    <div className="auth-bottom-note">PROJECT DATA · TEST / LIVE SEPARATION · RELIABILITY SIGNALS</div>
  </main>;
}
