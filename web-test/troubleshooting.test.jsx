import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { INCIDENT_KINDS } from '../packages/shared/src/detect';
import { TroubleList } from '../src/pages/Troubleshooting';
import { APP_TROUBLES, evidenceFor, RUN_QUERIES, TROUBLES } from '../src/lib/troubleshooting';

// Rendering only: without this the page would build a real sign-in client from whatever local env files exist.
vi.mock('../src/lib/api', () => ({ api: {} }));
vi.mock('../src/lib/auth', () => ({}));

const at = '2026-12-13T10:00:00Z';
const HOSTILE = '<img src=x onerror=alert(1)>';
const incident = (id, kind, subjectKey) => ({ id, kind, subjectKey, lastSeenAt: at, fix: { code: 'PROC_UNHANDLED', title: `incident ${id}` } });
const run = (deliveryId, httpStatusReturned, extra = {}) => ({ deliveryId, httpStatusReturned, provider: 'stripe', eventType: 'invoice.paid', outcome: 'failed', signature: 'valid', receivedAt: at, ...extra });
const empty = { incidents: [], runs: Object.fromEntries(Object.keys(RUN_QUERIES).map(name => [name, []])) };
const trouble = id => TROUBLES.find(item => item.id === id);
const render = data => renderToStaticMarkup(<MemoryRouter><TroubleList project={{ id: 'p' }} env="test" data={data}/></MemoryRouter>);

describe('troubleshooting page (P2.8)', () => {
  it('covers the nine problems of the phase, each with advice, using only kinds the backend has', () => {
    expect(TROUBLES).toHaveLength(9);
    expect(new Set(TROUBLES.map(item => item.id)).size).toBe(9);
    for (const item of TROUBLES) {
      expect(item.checks.length).toBeGreaterThanOrEqual(3);
      for (const kind of item.kinds) expect(INCIDENT_KINDS).toContain(kind);
    }
  });

  it('adds the app and API problems of workflows B and C, with their own ids and only real incident kinds', () => {
    expect(new Set([...TROUBLES, ...APP_TROUBLES].map(item => item.id)).size).toBe(TROUBLES.length + APP_TROUBLES.length);
    for (const item of APP_TROUBLES) {
      expect(item.checks.length).toBeGreaterThanOrEqual(3);
      for (const kind of item.kinds) expect(INCIDENT_KINDS).toContain(kind);
    }
    expect(render(null)).toContain('CORS error after deployment');
  });

  it('matches incidents by kind, and by provider where the problem is about one', () => {
    const data = { ...empty, incidents: [incident('a', 'failed', 'stripe:invoice.paid'), incident('b', 'failed', 'resend:email.delivered'), incident('c', 'env_var_missing', 'STRIPE_SECRET_KEY'), incident('d', 'failed', 'stripeish')] };
    expect(evidenceFor(trouble('paid-not-updated'), data).incidents.map(item => item.id)).toEqual(['a']);
    expect(evidenceFor(trouble('db-not-updating'), data).incidents.map(item => item.id)).toEqual(['a', 'b', 'd']);
    expect(evidenceFor(trouble('env-vars'), data).incidents.map(item => item.id)).toEqual(['c']);
  });

  it('shows at most three, and says how many more', () => {
    const data = { ...empty, incidents: ['1', '2', '3', '4', '5'].map(id => incident(id, 'double_processed', 'stripe')) };
    expect(evidenceFor(trouble('duplicates'), data)).toMatchObject({ more: 2 });
    expect(evidenceFor(trouble('duplicates'), data).incidents).toHaveLength(3);
  });

  it('picks runs by the status the handler returned', () => {
    const data = { ...empty, runs: { ...empty.runs, failed: [run('e', 500), run('f', 400), run('g', null)], invalid: [run('h', 400, { signature: 'invalid' })] } };
    expect(evidenceFor(trouble('returns-500'), data).runs.map(item => item.deliveryId)).toEqual(['e']);
    expect(evidenceFor(trouble('returns-400'), data).runs.map(item => item.deliveryId)).toEqual(['h', 'f']);
  });

  it('never reads silence as health, and renders stored text as text', () => {
    expect(render(empty)).toContain('That does not show it works');
    const html = render({ ...empty, incidents: [incident('x', 'env_var_missing', HOSTILE)], runs: { ...empty.runs, latest: [run('y', 200, { eventType: HOSTILE })] } });
    expect(html).not.toContain(HOSTILE);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('href="/app/incidents?incident=x"');
  });

  it('shows the advice before anything has loaded', () => {
    const html = render(null);
    expect(html).toContain('Signature verification failed');
    expect(html).not.toContain('What Signal recorded');
  });
});
