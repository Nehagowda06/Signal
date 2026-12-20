import { describe, expect, it } from 'vitest';
import { createMonitor } from '../src';

// A monitor with no usable API key is disabled: it sends nothing, but requireEnv() still answers locally
// with the getEnv option (seen on hosted Supabase: it logged "no getter given and no getEnv option").
describe('requireEnv on a disabled monitor', () => {
  const values: Record<string, string> = { PRESENT: 'x' };

  it('uses the getEnv option when no getter is passed', async () => {
    const monitor = createMonitor({ getEnv: (name) => values[name], onWarn: () => undefined });
    expect(monitor.enabled).toBe(false);
    await expect(monitor.requireEnv(['PRESENT', 'ABSENT'])).resolves.toEqual(['ABSENT']);
  });

  it('a getter passed to the call still wins, and a throwing getEnv never throws into the host', async () => {
    const monitor = createMonitor({ getEnv: () => { throw new Error('boom'); }, onWarn: () => undefined });
    await expect(monitor.requireEnv(['A'], () => 'set')).resolves.toEqual([]);
    await expect(monitor.requireEnv(['A'])).resolves.toEqual([]);
  });
});
