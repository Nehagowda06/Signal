import React, { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import AuthShell from '../components/AuthShell';
import PasswordField from '../components/PasswordField';
import ProviderIcon from '../components/ProviderIcon';
import { useAuth } from '../context/AppContext';
import { authRules, configError } from '../lib/config';
import { ACCOUNT_EXISTS, returnedWithCode, returnedWithError } from '../lib/auth';
import { useLoad } from '../lib/useLoad';
import { returnPath } from '../lib/navState';

const PROVIDER_FAILED = 'Sign-in with that account did not finish. Try again or use your email.';
const HAS_ACCOUNT = 'You already have an account with this email. Sign in below, or use “Forgot password?”. If you first used Google or GitHub, continue with that.';

export function ProviderButtons({ providers, busy, onPick }) {
  return providers.map(([id, name]) => <button key={id} type="button" className="button button-secondary auth-submit" disabled={busy} onClick={() => onPick(id)}><ProviderIcon id={id}/> Continue with {name}</button>);
}

export default function AuthPage({ mode = 'sign-in' }) {
  const isSignUp = mode === 'sign-up';
  const { user, ready, signIn, signUp, enabledProviders, signInWithProvider, busy } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState(location.state?.existingEmail ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const destination = returnPath(location.state?.from);
  const providers = useLoad(() => enabledProviders(), []).data ?? [];
  const cameBackEmpty = returnedWithError(location.search, location.hash) || (ready && returnedWithCode(location.search));

  if (user) return <Navigate to={destination} replace/>;

  const submit = async event => {
    event.preventDefault();
    setError('');
    try {
      const credentials = { email: email.trim(), password };
      const needsCode = isSignUp ? await signUp(credentials) : (await signIn(credentials)).needsCode;
      // Router state, not the URL: an email address never goes into a link or a server log.
      if (needsCode === ACCOUNT_EXISTS) {
        setPassword('');
        navigate('/auth/sign-in', { state: { ...location.state, existingEmail: credentials.email } });
      } else if (needsCode) navigate('/auth/confirm', { state: { email: credentials.email } });
    } catch (authError) {
      setError(authError.message || 'Authentication could not be completed.');
    }
  };

  const pick = async provider => {
    setError('');
    try {
      await signInWithProvider(provider);
    } catch (authError) {
      setError(authError.message || 'Could not start sign-in. Try again.');
    }
  };

  const problem = error || configError || (cameBackEmpty ? PROVIDER_FAILED : '');

  return <AuthShell title={isSignUp ? 'Create your workspace access.' : 'Welcome back.'} lead={isSignUp ? 'Start with a project. Connect your stack when you are ready.' : 'Sign in to continue to your projects.'}>
    <form onSubmit={submit}>
      <label>Email address<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="you@company.com"/></label>
      <PasswordField label="Password" autoComplete={isSignUp ? 'new-password' : 'current-password'} required minLength={isSignUp ? authRules.passwordMin : undefined} value={password} onChange={event => setPassword(event.target.value)} placeholder={isSignUp ? `At least ${authRules.passwordMin} characters` : 'Your password'}/>
      {!isSignUp && !problem && location.state?.existingEmail && <div className="auth-switch" role="status">{HAS_ACCOUNT}</div>}
      {problem && <div className="auth-error" role="alert">{problem}</div>}
      <button className="button button-blue auth-submit" type="submit" disabled={busy || Boolean(configError)}>{busy ? 'Please wait…' : isSignUp ? 'Create account' : 'Sign in'} <ArrowRight size={15}/></button>
      <ProviderButtons providers={providers} busy={busy} onPick={pick}/>
    </form>
    {!isSignUp && <div className="auth-switch"><Link to="/auth/forgot-password">Forgot password?</Link></div>}
    <div className="auth-switch">Have a code, or need a new one? <Link to="/auth/confirm">Confirm your email</Link></div>
    <div className="auth-switch">{isSignUp ? 'Already have an account?' : 'New to Signal?'} <Link to={isSignUp ? '/auth/sign-in' : '/auth/sign-up'}>{isSignUp ? 'Sign in' : 'Get started'}</Link></div>
  </AuthShell>;
}
