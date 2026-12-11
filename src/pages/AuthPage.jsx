import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { BrandMark } from '../components/UI';
import { useAuth } from '../context/AppContext';
import { configError } from '../lib/config';

export default function AuthPage({ mode = 'sign-in' }) {
  const isSignUp = mode === 'sign-up';
  const { user, signIn, signUp, busy } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const destination = location.state?.from?.pathname || '/app/projects';

  if (user) return <Navigate to={destination} replace/>;

  const submit = async event => {
    event.preventDefault();
    setError('');
    setSent(false);
    try {
      const credentials = { email: email.trim(), password };
      if (isSignUp) setSent(await signUp(credentials));
      else await signIn(credentials);
    } catch (authError) {
      setError(authError.message || 'Authentication could not be completed.');
    }
  };

  return <main className="auth-page">
    <div className="auth-topline"><Link to="/" aria-label="Back to home"><BrandMark/></Link><Link to="/" className="auth-back"><ArrowLeft size={14}/> Back to site</Link></div>
    <section className="auth-card">
      <div className="auth-card-mark"><ShieldCheck size={19}/></div>
      <span className="eyebrow">SIGNAL WORKSPACE</span>
      <h1>{isSignUp ? 'Create your workspace access.' : 'Welcome back.'}</h1>
      <p>{isSignUp ? 'Start with a project. Connect your stack when you are ready.' : 'Sign in to continue to your projects.'}</p>
      <form onSubmit={submit}>
        <label>Email address<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="you@company.com"/></label>
        <label>Password<input type="password" autoComplete={isSignUp ? 'new-password' : 'current-password'} required minLength={isSignUp ? 12 : undefined} value={password} onChange={event => setPassword(event.target.value)} placeholder={isSignUp ? 'At least 12 characters' : 'Your password'}/></label>
        {(error || configError) && <div className="auth-error" role="alert">{error || configError}</div>}
        {sent && <p role="status">Check your inbox to confirm the address, then sign in.</p>}
        <button className="button button-blue auth-submit" type="submit" disabled={busy || Boolean(configError)}>{busy ? 'Please wait…' : isSignUp ? 'Create account' : 'Sign in'} <ArrowRight size={15}/></button>
      </form>
      <div className="auth-switch">{isSignUp ? 'Already have an account?' : 'New to Signal?'} <Link to={isSignUp ? '/auth/sign-in' : '/auth/sign-up'}>{isSignUp ? 'Sign in' : 'Get started'}</Link></div>
      <small className="auth-footnote">Passwords are handled by Supabase Auth. Signal never stores them.</small>
    </section>
    <div className="auth-bottom-note">PROJECT DATA · TEST / LIVE SEPARATION · RELIABILITY SIGNALS</div>
  </main>;
}
