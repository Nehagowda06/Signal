import { describe, expect, it } from 'vitest';
import { buildFixPrompt, fixGuide } from '../src/fix-guide';

const redeliver = /GitHub does not send a failed delivery again/;

describe('provider-specific fix steps', () => {
  it('a failed or unfinished GitHub delivery says to redeliver it by hand', () => {
    for (const kind of ['failed', 'incomplete'] as const) {
      expect(fixGuide({ kind, evidence: { provider: 'github' } }).steps.join(' ')).toMatch(redeliver);
    }
  });
  it('other providers and other problems do not get the step', () => {
    for (const evidence of [{ provider: 'stripe' }, { provider: 'constructor' }, {}]) {
      expect(fixGuide({ kind: 'failed', evidence }).steps.join(' ')).not.toMatch(redeliver);
    }
    expect(fixGuide({ kind: 'signature_invalid', evidence: { provider: 'github' } }).steps.join(' ')).not.toMatch(redeliver);
  });
  it('the step is not put into the prompt for the AI tool', () => {
    const guide = fixGuide({ kind: 'failed', evidence: { provider: 'github' } });
    expect(buildFixPrompt({ builder: 'cursor', env: 'test', kind: 'failed', guide })).not.toMatch(redeliver);
  });
});
