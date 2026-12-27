import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import MarketingHeader from '../src/components/MarketingHeader';
import { appConfig } from '../src/config/demoData';

vi.mock('../src/context/AppContext', () => ({ useAuth: () => ({ user: null }) }));

const marked = path => [...renderToStaticMarkup(<MemoryRouter initialEntries={[path]}><MarketingHeader/></MemoryRouter>).matchAll(/<a [^>]*aria-current="page"[^>]*>/g)].map(match => /href="([^"]+)"/.exec(match[0])[1]);

describe('public top bar', () => {
  it('marks the page you are on, and only that one', () => {
    for (const { to } of appConfig.marketingNavigation) expect(marked(to)).toEqual([to]);
    expect(marked('/docs#faq')).toEqual(['/docs']);
  });
  it('marks nothing on the home page', () => expect(marked('/')).toEqual([]));
});
