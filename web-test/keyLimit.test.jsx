import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { KeyLimitNote, keysFull } from '../src/components/console/ApiKeys';

// Rendering only: without this the module would build a real sign-in client from whatever local env files exist.
vi.mock('../src/lib/api', () => ({ api: {} }));

const render = props => renderToStaticMarkup(<MemoryRouter><KeyLimitNote env="test" {...props}/></MemoryRouter>);

describe('Setup key limit', () => {
  it('is full at two active keys, and not before or while the count is unknown', () => {
    expect([undefined, 0, 1, 2, 3].map(keysFull)).toEqual([false, false, false, true, true]);
  });

  it('says where to revoke once both slots are used', () => {
    const html = render({ activeKeys: 2 });
    expect(html).toContain('Two test keys are already active.');
    expect(html).toContain('href="/app/settings#credentials"');
  });

  it('stays quiet with a free slot, and while a new secret is on screen', () => {
    expect(render({ activeKeys: 1 })).toBe('');
    expect(render({ activeKeys: 2, justCreated: true })).toBe('');
  });
});
