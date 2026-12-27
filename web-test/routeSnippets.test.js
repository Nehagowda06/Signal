import { describe, expect, it } from 'vitest';
import { createMonitor } from '../packages/sdk/src';
import { ROUTE_SNIPPETS, routePrompt, SDK_INSTALL } from '../src/lib/snippets';

describe('API route setup code (workflows B and C)', () => {
  it('calls only what the SDK has, and imports the published package', () => {
    const monitor = createMonitor({ apiKey: '', ingestUrl: '' });
    for (const { code } of Object.values(ROUTE_SNIPPETS)) {
      expect(code).toContain("from '@signal-sdk/monitor'");
      expect(code).not.toContain('signal-sdk.mjs');
      const used = [...code.matchAll(/monitor\.([a-zA-Z]+)\(/g)].map(match => match[1]);
      expect(used.length).toBeGreaterThan(1);
      for (const name of used) expect(typeof monitor[name], name).toBe('function');
    }
  });

  it('the prompt carries the matching code and no key', () => {
    expect(routePrompt('vercel', 'v0')).toContain('monitor.route(');
    expect(routePrompt('custom', 'replit')).toContain('monitor.express(');
    expect(routePrompt('vercel', 'v0')).toContain(SDK_INSTALL);
    for (const workflow of ['vercel', 'custom']) expect(routePrompt(workflow, 'cursor')).not.toMatch(/sig_(test|live)_|whsec_|sk_(test|live)_/);
  });
});
