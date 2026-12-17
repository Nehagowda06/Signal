import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { supportedWorkflows } from '../src/config/marketingIntegrations';

// Visitors and testers read these words: no internal names and no "coming soon" placeholders.
describe('visible copy', () => {
  it('workflows carry no internal phase names', () => {
    for (const workflow of supportedWorkflows) {
      expect(workflow).not.toHaveProperty('phase');
      expect(JSON.stringify(workflow)).not.toMatch(/Workflow [A-Z]\b/);
    }
  });

  it('the docs page promises nothing that is not there', () => {
    const page = readFileSync(new URL('../src/pages/MarketingSubpages.jsx', import.meta.url), 'utf8');
    expect(page).not.toMatch(/will live here|replaceable preview|SDK references/);
  });
});
