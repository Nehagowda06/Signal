import { describe, expect, it } from 'vitest';
import { buildItems, filterItems, MAX_RESULTS } from '../src/lib/searchItems';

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
    expect(labels(filterItems(items, 'events'))).toEqual(['Webhook events', 'Billing events']);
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
});
