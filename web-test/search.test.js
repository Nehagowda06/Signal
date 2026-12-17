import { describe, expect, it } from 'vitest';
import { buildDataItems, buildItems, filterItems, MAX_RESULTS } from '../src/lib/searchItems';

const pages = [
  { label: 'Projects', to: '/app/projects' },
  { label: 'Overview', to: '/app/overview' },
  { label: 'Webhook events', to: '/app/events' },
  { label: 'API checks', to: '/app/checks' },
  { label: 'Incidents', to: '/app/incidents' },
];
const projects = [
  { id: 'p1', name: 'Acme shop' },
  { id: 'p2', name: 'Billing events' },
];
const items = buildItems(pages, projects);
const labels = list => list.map(item => item.label);

describe('top-bar search items', () => {
  it('lists pages, extra pages and projects once each', () => {
    expect(labels(items)).toEqual(expect.arrayContaining(['Overview', 'Settings', 'New project', 'Docs', 'Acme shop', 'Billing events']));
    expect(new Set(items.map(item => item.key)).size).toBe(items.length);
  });

  it('a project result selects that project and goes to the overview', () => {
    const hit = filterItems(items, 'acme')[0];
    expect(hit).toMatchObject({ projectId: 'p1', to: '/app/overview' });
  });

  it('ranks starts-with before word-start before contains', () => {
    expect(labels(filterItems(items, 'events'))).toEqual(['Webhook events', 'Duplicate webhook events', 'Billing events']);
    expect(labels(filterItems(items, 'o'))[0]).toBe('Overview');
  });

  it('matches case-insensitively and ignores surrounding spaces', () => {
    expect(labels(filterItems(items, '  SETT '))).toEqual(['Settings']);
  });

  it('empty query shows the first results, capped', () => {
    expect(filterItems(items, '')).toHaveLength(Math.min(MAX_RESULTS, items.length));
    expect(filterItems(items, undefined)).toHaveLength(Math.min(MAX_RESULTS, items.length));
  });

  it('no match gives an empty list', () => {
    expect(filterItems(items, 'zzzz')).toEqual([]);
  });

  it('caps the result count', () => {
    const many = buildItems(pages, Array.from({ length: 50 }, (_, i) => ({ id: `id${i}`, name: `shop ${i}` })));
    expect(filterItems(many, 'shop')).toHaveLength(MAX_RESULTS);
  });

  it('treats regex characters and hostile names as plain text', () => {
    const hostile = buildItems(pages, [{ id: 'x', name: '<img src=x onerror=alert(1)>(.*' }]);
    expect(filterItems(hostile, '(.*')[0].label).toBe('<img src=x onerror=alert(1)>(.*');
    expect(() => filterItems(hostile, '[')).not.toThrow();
  });

  it('skips malformed project rows and over-long queries', () => {
    const odd = buildItems(pages, [null, { id: 1, name: 'x' }, { id: 'ok', name: 'Fine' }, {}]);
    expect(odd.filter(item => item.projectId)).toHaveLength(1);
    expect(() => filterItems(items, 'a'.repeat(10_000))).not.toThrow();
  });

  it('finds settings cards and guides, and points at their anchors', () => {
    const keys = filterItems(items, 'app keys')[0];
    expect(keys).toMatchObject({ label: 'App keys', to: '/app/settings', hash: 'credentials' });
    const guide = filterItems(items, 'stripe webhook')[0];
    expect(guide).toMatchObject({ to: '/app/troubleshooting', hash: 'stripe-webhook' });
  });
});

describe('top-bar search: project data', () => {
  const data = buildDataItems({
    monitors: [{ id: 'm1', name: 'Billing API', url: 'https://billing.example.com/health' }, { id: 5, name: 'bad' }, { id: 'm2', name: '' }],
    incidents: [{ id: 'i1', fix: { title: 'Handler crashed' }, subjectKey: 'stripe:invoice.paid' }, { id: 'i2' }],
    deliveries: [
      { deliveryId: 'd1', eventType: 'invoice.paid', provider: 'stripe' },
      { deliveryId: 'd2', eventType: 'invoice.paid', provider: 'stripe' },
      { deliveryId: 'd3', eventType: null, provider: 'resend' },
      { deliveryId: 4 },
    ],
  });
  const all = [...items, ...data];

  it('turns monitors, incidents and events into results with links, skipping malformed rows', () => {
    expect(data.map(item => item.key)).toEqual(['monitor:m1', 'incident:i1', 'event:d1', 'event:d3']);
    expect(data.find(item => item.key === 'incident:i1').to).toBe('/app/incidents?incident=i1');
    expect(data.find(item => item.key === 'event:d1').to).toBe('/app/events?delivery=d1');
    expect(data.find(item => item.key === 'event:d3').label).toBe('Unknown event');
  });

  it('keeps one row per kind of event', () => {
    expect(data.filter(item => item.group === 'Event' && item.label === 'invoice.paid')).toHaveLength(1);
  });

  it('matches on the hint (address, subject) after the label', () => {
    expect(filterItems(all, 'billing.example.com')[0].key).toBe('monitor:m1');
    const ranked = filterItems(all, 'invoice').map(item => item.key);
    expect(ranked[0]).toBe('event:d1');
    expect(ranked).toContain('incident:i1');
  });

  it('copes with missing lists and hostile ids in links', () => {
    expect(buildDataItems()).toEqual([]);
    const odd = buildDataItems({ incidents: [{ id: 'a b&c=1', fix: { title: 'x' } }] });
    expect(odd[0].to).toBe('/app/incidents?incident=a%20b%26c%3D1');
  });
});
