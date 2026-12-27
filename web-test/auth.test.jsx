import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const calls = [];
let reply = {};
vi.mock('@supabase/auth-js', () => ({
  AuthClient: class {
    constructor(options) { calls.push(['client', options]); }
    onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }
    async signInWithPassword(input) { calls.push(['signIn', input]); return { data: {}, error: reply.error ?? null }; }
    async signUp(input) { calls.push(['signUp', input]); return { data: { session: reply.session ?? null, user: reply.user ?? null }, error: reply.error ?? null }; }
    async resend(input) { calls.push(['resend', input]); return { error: reply.error ?? null }; }
    async resetPasswordForEmail(...input) { calls.push(['reset', ...input]); return { error: reply.error ?? null }; }
    async verifyOtp(input) { calls.push(['verify', input]); return { error: reply.error ?? null }; }
    async updateUser(input) { calls.push(['update', input]); return { error: reply.error ?? null }; }
    async signInWithOAuth(input) { calls.push(['oauth', input]); return { data: {}, error: reply.error ?? null }; }
  },
}));

const email = 'someone@example.test';
const map = new Map();
const storage = { getItem: key => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: key => void map.delete(key) };
let auth, pages, AuthPage, AuthProvider;

beforeAll(async () => {
  vi.stubEnv('VITE_SUPABASE_URL', 'http://127.0.0.1:54321');
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.stubEnv('VITE_API_BASE_URL', 'http://127.0.0.1:3001');
  vi.stubGlobal('sessionStorage', storage);
  vi.stubGlobal('window', { sessionStorage: storage, location: { origin: 'https://app.example.test' } });
  auth = await import('../src/lib/auth');
  pages = await import('../src/pages/AuthCode');
  AuthPage = (await import('../src/pages/AuthPage')).default;
  ({ AuthProvider } = await import('../src/context/AppContext'));
});
beforeEach(() => { reply = {}; calls.splice(1); map.clear(); });

describe('email-code auth calls', () => {
  it('asks for codes, never for a link back to us', async () => {
    expect(await auth.signUp({ email, password: 'p' })).toBe(true);
    await auth.sendResetCode(email);
    await auth.resendSignupCode(email);
    expect(calls.slice(1)).toEqual([['signUp', { email, password: 'p' }], ['reset', email], ['resend', { type: 'signup', email }]]);
  });

  it('tells a taken address apart from a new or still unconfirmed one', async () => {
    const signUp = () => auth.signUp({ email, password: 'p' });
    reply = { user: { identities: [] } };
    expect(await signUp()).toBe(auth.ACCOUNT_EXISTS);
    for (const code of ['user_already_exists', 'email_exists']) {
      reply = { error: { status: 422, code } };
      expect(await signUp()).toBe(auth.ACCOUNT_EXISTS);
    }
    reply = { user: { identities: [{ provider: 'email' }] } };
    expect(await signUp()).toBe(true); // a code was sent
  });

  it('checks each code with its own type', async () => {
    await auth.verifySignupCode({ email, code: '123456' });
    await auth.verifyResetCode({ email, code: '654321' });
    expect(calls.slice(1)).toEqual([['verify', { email, token: '123456', type: 'email' }], ['verify', { email, token: '654321', type: 'recovery' }]]);
  });

  it('sends an unconfirmed sign-in to code entry, and gives one message for every other refusal', async () => {
    reply = { error: { status: 400, code: 'email_not_confirmed' } };
    expect(await auth.signIn({ email, password: 'p' })).toEqual({ needsCode: true });
    reply = { error: { status: 400, code: 'invalid_credentials' } };
    await expect(auth.signIn({ email, password: 'p' })).rejects.toThrow('Sign-in failed');
  });

  it('a throttled request for a code looks like a successful one; a failing service does not', async () => {
    reply = { error: { status: 429 } };
    await expect(auth.sendResetCode(email)).resolves.toBeUndefined();
    await expect(auth.resendSignupCode(email)).resolves.toBeUndefined();
    reply = { error: { status: 500 } };
    await expect(auth.sendResetCode(email)).rejects.toThrow('Could not send the email');
  });

  it('tells a bad code from a service that did not answer', async () => {
    const check = () => auth.verifyResetCode({ email, code: '000000' });
    reply = { error: { status: 403, code: 'otp_expired' } };
    await expect(check()).rejects.toThrow('wrong or has expired');
    reply = { error: { status: 0 } };
    await expect(check()).rejects.toThrow('Could not reach');
    reply = { error: { status: 429 } };
    await expect(check()).rejects.toThrow('Too many attempts');
  });

  it('does not blame the address or the password for a server fault or no answer', async () => {
    for (const status of [500, 503, 0]) {
      reply = { error: { status, code: 'unexpected_failure' } };
      await expect(auth.signUp({ email, password: 'p' })).rejects.toThrow('right now');
      await expect(auth.signIn({ email, password: 'p' })).rejects.toThrow('Could not reach');
    }
    reply = { error: { status: 400, code: 'email_address_invalid' } };
    await expect(auth.signUp({ email, password: 'p' })).rejects.toThrow('Check the address');
  });

  it('explains a refused new password', async () => {
    reply = { error: { status: 422, code: 'same_password' } };
    await expect(auth.setNewPassword('p')).rejects.toThrow('differs from your current one');
    reply = { error: { status: 422, code: 'weak_password' } };
    await expect(auth.setNewPassword('p')).rejects.toThrow('longer or less common');
    reply = { error: { status: 401 } };
    await expect(auth.setNewPassword('p')).rejects.toThrow('Send a new code');
  });
});

describe('email-code screens', () => {
  const render = (element, state) => renderToStaticMarkup(<MemoryRouter initialEntries={[{ pathname: '/x', state }]}><AuthProvider>{element}</AuthProvider></MemoryRouter>);

  it('sign in says why someone arrived from sign up, with the address filled in', () => {
    const html = render(<AuthPage/>, { existingEmail: email });
    expect(html).toContain('You already have an account');
    expect(html).toContain(`value="${email}"`);
    expect(render(<AuthPage/>)).not.toContain('You already have an account with');
    expect(render(<AuthPage mode="sign-up"/>, { existingEmail: email })).not.toContain('You already have an account with');
  });

  it('sign in links to reset and to confirmation', () => {
    const html = render(<AuthPage/>);
    expect(html).toContain('href="/auth/forgot-password"');
    expect(html).toContain('href="/auth/confirm"');
  });

  it('code entry works when opened directly, with the address filled in when known', () => {
    for (const Screen of [pages.ConfirmEmail, pages.ResetPassword]) {
      const html = render(<Screen/>);
      expect(html).toContain('autoComplete="one-time-code"');
      expect(html).toContain('Send a new code');
      expect(html).not.toContain('type="password"');
      expect(render(<Screen/>, { email })).toContain(`value="${email}"`);
    }
  });

  it('matches the Supabase settings: 8-character passwords, 6-digit codes, 15 minutes', () => {
    expect(render(<AuthPage mode="sign-up"/>)).toContain('minLength="8"');
    expect(render(<AuthPage/>)).not.toContain('minLength=');
    for (const Screen of [pages.ConfirmEmail, pages.ResetPassword]) {
      const html = render(<Screen/>);
      expect(html).toContain('6-digit code');
      expect(html).toContain('pattern="[0-9]{6}"');
      expect(html).toContain('15 minutes');
    }
  });

  it('password fields start hidden, with a labelled button that shows them', () => {
    for (const html of [render(<AuthPage/>), render(<AuthPage mode="sign-up"/>)]) {
      const [, id] = html.match(/<label for="([^"]+)">Password<\/label>/);
      expect(html).toContain(`id="${id}" type="password"`);
      expect(html).toContain('type="button" aria-label="Show password"');
      expect(html).toContain('spellcheck="false"');
    }
    expect(render(<AuthPage/>)).toContain('autoComplete="current-password"');
    expect(render(<AuthPage mode="sign-up"/>)).toContain('autoComplete="new-password"');
  });

  it('forgot password asks for the address only', () => {
    const html = render(<pages.ForgotPassword/>);
    expect(html).toContain('type="email"');
    expect(html).not.toContain('type="password"');
  });
});

describe('sign in with Google or GitHub', () => {
  const settings = external => async () => ({ ok: true, json: async () => ({ external }) });

  it('offers only what Supabase says is switched on, and nothing when it cannot be asked', async () => {
    expect(await auth.enabledProviders(settings({ google: true, github: true, facebook: true }))).toEqual([['google', 'Google'], ['github', 'GitHub']]);
    expect(await auth.enabledProviders(settings({ google: false, github: true }))).toEqual([['github', 'GitHub']]);
    expect(await auth.enabledProviders(settings({ google: 'true' }))).toEqual([]);
    expect(await auth.enabledProviders(async () => ({ ok: false }))).toEqual([]);
    expect(await auth.enabledProviders(async () => { throw new Error('offline'); })).toEqual([]);
  });

  it('returns to this site\'s own sign-in page, and says plainly when it cannot start', async () => {
    await auth.signInWithProvider('github');
    expect(calls.at(-1)).toEqual(['oauth', { provider: 'github', options: { redirectTo: 'https://app.example.test/auth/sign-in' } }]);
    reply = { error: { status: 400 } };
    await expect(auth.signInWithProvider('google')).rejects.toThrow('Could not start sign-in');
  });

  it('notices a failed return, in the query or the fragment', () => {
    expect(auth.returnedWithError('?error=access_denied')).toBe(true);
    expect(auth.returnedWithError('', '#error=server_error&error_description=x')).toBe(true);
    expect(auth.returnedWithError('?code=abc')).toBe(false);
    expect(auth.returnedWithCode('?code=abc')).toBe(true);
    expect(auth.returnedWithCode('')).toBe(false);
  });

  it('never shows the text a provider sent back', () => {
    const html = renderToStaticMarkup(<MemoryRouter initialEntries={['/auth/sign-in?error=x&error_description=%3Cimg%20src%3Dx%3Ehostile']}><AuthProvider><AuthPage/></AuthProvider></MemoryRouter>);
    expect(html).toContain('did not finish');
    expect(html).not.toContain('hostile');
  });

  it('draws one button for each provider', async () => {
    const { ProviderButtons } = await import('../src/pages/AuthPage');
    const html = renderToStaticMarkup(<ProviderButtons providers={[['google', 'Google'], ['github', 'GitHub']]} busy={false} onPick={() => {}}/>);
    expect(html).toContain('Continue with Google');
    expect(html).toContain('Continue with GitHub');
    expect(html.match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(2);
    expect(renderToStaticMarkup(<ProviderButtons providers={[]} busy={false} onPick={() => {}}/>)).toBe('');
  });
});
