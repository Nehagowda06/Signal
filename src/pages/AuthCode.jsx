import React, { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import AuthShell from '../components/AuthShell';
import PasswordField from '../components/PasswordField';
import { useAuth } from '../context/AppContext';
import { authRules, configError } from '../lib/config';

// Emailed one-time codes, never links: a code works in any tab or on any device. The address travels in router state only.

/** Matches Supabase's default minimum time between two emails to one address. */
const RESEND_SECONDS = 60;
/** Which address this tab is resetting. A reset code signs the tab in before the new password exists. */
const RESET_KEY = 'signal.passwordReset';
const HOME = '/app/projects';

function useAttempt() {
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const attempt = async (action, done = '') => {
    setError('');
    setNotice('');
    try {
      await action();
      setNotice(done);
      return true;
    } catch (authError) {
      setError(authError.message || 'Authentication could not be completed.');
      return false;
    }
  };
  return { error, notice, attempt };
}

const EmailField = ({ email, setEmail }) => <label>Email address<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="you@company.com"/></label>;

const CodeField = ({ code, setCode }) => <label>{authRules.codeLength}-digit code<input type="text" inputMode="numeric" autoComplete="one-time-code" required pattern={`[0-9]{${authRules.codeLength}}`} value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, authRules.codeLength))} placeholder="From your email"/></label>;

const Messages = ({ error, notice }) => <>
  {(error || configError) && <div className="auth-error" role="alert">{error || configError}</div>}
  {notice && <div className="auth-switch" role="status">{notice}</div>}
</>;

const Submit = ({ busy, children }) => <button className="button button-blue auth-submit" type="submit" disabled={busy || Boolean(configError)}>{busy ? 'Please wait…' : children} <ArrowRight size={15}/></button>;

const BackToSignIn = () => <div className="auth-switch"><Link to="/auth/sign-in">Back to sign in</Link></div>;

function ResendButton({ email, busy, send }) {
  const [wait, setWait] = useState(0);
  useEffect(() => {
    if (wait <= 0) return undefined;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);
  const click = async () => { if (await send()) setWait(RESEND_SECONDS); };
  return <button type="button" className="button button-secondary auth-submit" disabled={busy || wait > 0 || !email.trim() || Boolean(configError)} onClick={click}>{wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}</button>;
}

export function ConfirmEmail() {
  const { user, busy, verifySignupCode, resendSignupCode } = useAuth();
  const location = useLocation();
  const [email, setEmail] = useState(location.state?.email ?? '');
  const [code, setCode] = useState('');
  const { error, notice, attempt } = useAttempt();

  if (user) return <Navigate to={HOME} replace/>;

  const submit = event => {
    event.preventDefault();
    attempt(() => verifySignupCode({ email: email.trim(), code }));
  };

  return <AuthShell title="Confirm your email." lead={`Enter the code we emailed you. It works for ${authRules.codeMinutes} minutes, and you can read the email on any device. Not in your inbox? Check your spam folder.`}>
    <form onSubmit={submit}>
      <EmailField email={email} setEmail={setEmail}/>
      <CodeField code={code} setCode={setCode}/>
      <Messages error={error} notice={notice}/>
      <Submit busy={busy}>Confirm</Submit>
      <ResendButton email={email} busy={busy} send={() => attempt(() => resendSignupCode(email.trim()), 'If that address is waiting for confirmation, a new code is on its way. Check your spam folder too.')}/>
    </form>
    <div className="auth-switch">No code? You may already have an account. <Link to="/auth/forgot-password">Reset your password</Link></div>
    <BackToSignIn/>
  </AuthShell>;
}

export function ForgotPassword() {
  const { user, busy, sendResetCode } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const { error, notice, attempt } = useAttempt();

  if (user) return <Navigate to={HOME} replace/>;

  const submit = async event => {
    event.preventDefault();
    if (await attempt(() => sendResetCode(email.trim()))) navigate('/auth/reset-password', { state: { email: email.trim(), sent: true } });
  };

  return <AuthShell title="Reset your password." lead="We email you a code. Enter it here or on any other device.">
    <form onSubmit={submit}>
      <EmailField email={email} setEmail={setEmail}/>
      <Messages error={error} notice={notice}/>
      <Submit busy={busy}>Email me a code</Submit>
    </form>
    <div className="auth-switch">Already have a code? <Link to="/auth/reset-password">Enter it</Link></div>
    <BackToSignIn/>
  </AuthShell>;
}

export function ResetPassword() {
  const { user, busy, verifyResetCode, sendResetCode, setNewPassword } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [email, setEmail] = useState(location.state?.email ?? '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const { error, notice, attempt } = useAttempt();
  const resetting = sessionStorage.getItem(RESET_KEY);
  const codeAccepted = Boolean(user) && user.email.toLowerCase() === resetting;

  if (user && !codeAccepted) return <Navigate to={HOME} replace/>;

  const verify = async event => {
    event.preventDefault();
    // Marked before the check: success signs in at once, and this screen must then ask for the password, not leave.
    sessionStorage.setItem(RESET_KEY, email.trim().toLowerCase());
    if (!await attempt(() => verifyResetCode({ email: email.trim(), code }))) sessionStorage.removeItem(RESET_KEY);
  };
  const save = async event => {
    event.preventDefault();
    if (!await attempt(() => setNewPassword(password))) return;
    sessionStorage.removeItem(RESET_KEY);
    navigate(HOME, { replace: true });
  };

  if (codeAccepted) {
    return <AuthShell title="Set a new password." lead="Your code was accepted. Choose the password you will sign in with.">
      <form onSubmit={save}>
        <PasswordField label="New password" autoComplete="new-password" required minLength={authRules.passwordMin} value={password} onChange={event => setPassword(event.target.value)} placeholder={`At least ${authRules.passwordMin} characters`}/>
        <Messages error={error} notice={notice}/>
        <Submit busy={busy}>Save password</Submit>
      </form>
    </AuthShell>;
  }

  return <AuthShell title="Enter your reset code." lead={`${location.state?.sent ? 'If that address has an account, a code is on its way.' : 'Enter the code from your email.'} It works for ${authRules.codeMinutes} minutes, on any device. Not in your inbox? Check your spam folder.`}>
    <form onSubmit={verify}>
      <EmailField email={email} setEmail={setEmail}/>
      <CodeField code={code} setCode={setCode}/>
      <Messages error={error} notice={notice}/>
      <Submit busy={busy}>Check code</Submit>
      <ResendButton email={email} busy={busy} send={() => attempt(() => sendResetCode(email.trim()), 'If that address has an account, a new code is on its way. Check your spam folder too.')}/>
    </form>
    <BackToSignIn/>
  </AuthShell>;
}
