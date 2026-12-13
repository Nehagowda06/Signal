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
