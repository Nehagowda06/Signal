import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadWith(values) {
  for (const name of ['VITE_API_BASE_URL', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']) vi.stubEnv(name, values[name] ?? '');
  vi.resetModules();
  return import('../src/lib/config.js');
}

afterEach(() => vi.unstubAllEnvs());

const full = { VITE_API_BASE_URL: 'http://127.0.0.1:3001', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test' };

describe('what a visitor reads when the site is not set up', () => {
  it('never names a setting or a key', async () => {
    for (const values of [{}, { ...full, VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_test' }]) {
      const { configError } = await loadWith(values);
      expect(configError).toBe('Sign-in is not available right now. Please try again later.');
    }
  });

  it('is empty when all three values are set', async () => {
    expect((await loadWith(full)).configError).toBe('');
  });
});

describe('which values sign-in needs', () => {
  it('works without the API address', async () => {
    expect((await loadWith({ ...full, VITE_API_BASE_URL: '' })).configError).toBe('');
  });

  it('refuses a dashboard page address in place of the project address', async () => {
    for (const address of ['https://supabase.com/dashboard/project/abc', 'https://supabase.com', 'abc.supabase.co']) {
      expect((await loadWith({ ...full, VITE_SUPABASE_URL: address })).configError).not.toBe('');
    }
    expect((await loadWith({ ...full, VITE_SUPABASE_URL: 'https://abc.supabase.co/' })).configError).toBe('');
  });
});

describe('API calls with no API address', () => {
  it('say so, and send nothing', async () => {
    const { createRequest } = await import('../src/lib/http.js');
    const fetchImpl = vi.fn();
    const request = createRequest({ baseUrl: '', getToken: async () => 'tok', fetchImpl });
    await expect(request('GET', '/v1/projects')).rejects.toMatchObject({ code: 'not_available' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
