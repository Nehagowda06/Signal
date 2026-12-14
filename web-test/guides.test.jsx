import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import BuilderGuide from '../src/components/console/BuilderGuide';
import { guideFor } from '../src/lib/guides';
import { installPrompt, RESEND_SNIPPET, SDK_IMPORT, SNIPPETS } from '../src/lib/snippets';
import sdk from '../packages/sdk/package.json';

const BUILDERS = ['lovable', 'bolt', 'claude_code'];
const textOf = guide => guide.steps.flat().join(' ');

describe('per-builder setup guides (P2.8)', () => {
  it('exist for the three Supabase builders only; other stacks and builders are a later phase', () => {
    for (const builder of BUILDERS) expect(guideFor('supabase', builder), builder).not.toBeNull();
    for (const builder of ['v0', 'cursor', 'replit', 'constructor', '__proto__', undefined]) expect(guideFor('supabase', builder)).toBeNull();
    for (const workflow of ['vercel', 'custom', undefined]) expect(guideFor(workflow, 'lovable')).toBeNull();
  });

  it.each(BUILDERS)('%s: every setting, the JWT switch, a test event, where to look, and official sources', builder => {
    const guide = guideFor('supabase', builder);
    const text = textOf(guide);
    for (const name of ['SIGNAL_API_KEY', 'SIGNAL_INGEST_URL', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET']) expect(text).toContain(name);
    expect(text).toMatch(/verify[_-]jwt/);
    expect(text).toContain('stripe trigger customer.subscription.created');
    expect(text).toMatch(/logs/i);
    expect(guide.steps.length).toBeGreaterThanOrEqual(5);
    for (const [, url] of guide.sources) expect(new URL(url).hostname).toMatch(/^(docs\.lovable\.dev|support\.bolt\.new|supabase\.com)$/);
    expect(JSON.stringify(guide)).not.toMatch(/sig_(test|live)_|whsec_|sk_(test|live)_/);
  });

  it('renders as text with safe external links, and nothing for another stack', () => {
    const html = renderToStaticMarkup(<BuilderGuide workflow="supabase" builder="claude_code" name="Claude Code"/>);
    expect(html).toContain('Step by step in Claude Code');
    expect(html).toContain('supabase functions deploy &lt;your-function&gt; --no-verify-jwt');
    expect(html).toContain('rel="noreferrer"');
    expect(renderToStaticMarkup(<BuilderGuide workflow="vercel" builder="lovable" name="Lovable"/>)).toBe('');
  });

  it('Supabase code and prompt load the SDK from npm at one exact version, with no file to add', () => {
    expect(SDK_IMPORT).toMatch(new RegExp(`^npm:${sdk.name}@\\d+\\.\\d+\\.\\d+$`));
    for (const code of [SNIPPETS.supabase.code, RESEND_SNIPPET.code]) {
      expect(code).toContain(`from '${SDK_IMPORT}';`);
      expect(code).not.toContain('signal-sdk.mjs');
    }
    for (const builder of BUILDERS) expect(installPrompt('supabase', builder), builder).toContain(SDK_IMPORT);
    expect(installPrompt('vercel', 'v0')).toContain('file signal-sdk.mjs');
  });

  it('the AI-builder prompt asks for verify_jwt = false on Supabase only', () => {
    expect(installPrompt('supabase', 'lovable')).toContain('verify_jwt = false');
    expect(installPrompt('vercel', 'v0')).not.toContain('verify_jwt');
  });
});
