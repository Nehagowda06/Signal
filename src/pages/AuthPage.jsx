import React, { useState } from 'react';
import { ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { BrandMark } from '../components/UI';
import { useAuth } from '../context/AppContext';

export default function AuthPage({ mode = 'sign-in' }) {
  const isSignUp = mode === 'sign-up';
  const { user, signIn, signUp, devBypass, busy } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const destination = location.state?.from?.pathname || '/app/projects';

  if (user) return <Navigate to="/app/projects" replace/>;

  const submit = async event => {
    event.preventDefault();
    setError('');
    try {
      const action = isSignUp ? signUp : signIn;
      await action({ email: email.trim(), password });
      navigate(destination, { replace: true });
    } catch (authError) {
      setError(authError.message || 'Authentication could not be completed.');
    }
  };

  const skipAuth = async () => {
    setError('');
    try {
      await devBypass();
      navigate('/app/projects', { replace: true });
    } catch (authError) {
      setError(authError.message || 'Development bypass unavailable.');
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
        <label>Password<input type="password" autoComplete={isSignUp ? 'new-password' : 'current-password'} required minLength={8} value={password} onChange={event => setPassword(event.target.value)} placeholder="At least 8 characters"/></label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        <button className="button button-blue auth-submit" type="submit" disabled={busy}>{busy ? 'Please wait…' : isSignUp ? 'Create account' : 'Sign in'} <ArrowRight size={15}/></button>
      </form>
      <div className="auth-switch">{isSignUp ? 'Already have an account?' : 'New to Signal?'} <Link to={isSignUp ? '/auth/sign-in' : '/auth/sign-up'}>{isSignUp ? 'Sign in' : 'Get started'}</Link></div>
      {import.meta.env.DEV && <div className="dev-auth-tools"><span>LOCAL DEVELOPMENT ONLY</span><button type="button" onClick={skipAuth} disabled={busy}>cat- <small>skip auth for this preview</small></button></div>}
      <small className="auth-footnote">Authentication is currently running through a replaceable local preview adapter.</small>
    </section>
    <div className="auth-bottom-note">PROJECT DATA · TEST / LIVE SEPARATION · RELIABILITY SIGNALS</div>
  </main>;
}
