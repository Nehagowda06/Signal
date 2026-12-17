// Top-bar search: what can be found and how a typed query is matched. Pure, no network.
// Every label and hint can come from a customer's app (event types, monitor names, project names): render as text only.

import { TROUBLES } from './troubleshooting';

export const MAX_RESULTS = 8;
export const MAX_QUERY = 100;
export const DATA_LIMIT = 50;

const EXTRA_PAGES = [
  { label: 'New project', to: '/app/projects/new', hint: 'Connect another app' },
  { label: 'Docs', to: '/docs', hint: 'Guides and examples' },
];

// The ids are the anchors on the Settings page.
const SETTINGS_SECTIONS = [
  ['general', 'General', 'Rename or delete the project'],
  ['credentials', 'App keys', 'Create or revoke a key'],
  ['notifications', 'Alert recipients', 'Who gets alert emails'],
  ['rules', 'Alert rules', 'Which problems send email'],
  ['steps', 'Required steps', 'Steps a webhook must report'],
  ['function-settings', 'Secrets your app needs', 'Names your app reported'],
  ['activity', 'Your activity', 'Security log of your account'],
  ['account', 'Account', 'Delete your account'],
];

const text = value => (typeof value === 'string' ? value : '');

/** pages = [{label, to}] (the sidebar), projects = [{id, name}]. Everything that needs no request. */
export function buildItems(pages, projects) {
  const items = [];
  for (const page of pages) items.push({ key: `page:${page.to}`, group: 'Page', label: page.label, to: page.to });
  for (const page of EXTRA_PAGES) {
    if (!items.some(item => item.to === page.to)) items.push({ key: `page:${page.to}`, group: 'Page', label: page.label, hint: page.hint, to: page.to });
  }
  items.push({ key: 'page:/app/settings', group: 'Page', label: 'Settings', hint: 'Keys, recipients, rules', to: '/app/settings' });
  for (const [id, label, hint] of SETTINGS_SECTIONS) items.push({ key: `setting:${id}`, group: 'Settings', label, hint, to: '/app/settings', hash: id });
  for (const trouble of TROUBLES) items.push({ key: `guide:${trouble.id}`, group: 'Guide', label: trouble.title, hint: 'Troubleshooting', to: '/app/troubleshooting', hash: trouble.id });
  for (const project of projects) {
    if (typeof project?.id !== 'string' || typeof project?.name !== 'string') continue;
    items.push({ key: `project:${project.id}`, group: 'Project', label: project.name, hint: 'Open project', to: '/app/overview', projectId: project.id });
  }
  return items;
}

/** What the active project holds: monitors, incidents and recent webhook events (as the API returns them). */
export function buildDataItems({ monitors = [], incidents = [], deliveries = [] } = {}) {
  const items = [];
  for (const monitor of monitors) {
    if (typeof monitor?.id !== 'string' || !text(monitor.name)) continue;
    items.push({ key: `monitor:${monitor.id}`, group: 'API check', label: monitor.name, hint: text(monitor.url), to: '/app/checks' });
  }
  for (const incident of incidents) {
    const title = text(incident?.fix?.title);
    if (typeof incident?.id !== 'string' || !title) continue;
    items.push({ key: `incident:${incident.id}`, group: 'Incident', label: title, hint: text(incident.subjectKey), to: `/app/incidents?incident=${encodeURIComponent(incident.id)}` });
  }
  const seen = new Set();
  for (const delivery of deliveries) {
    if (typeof delivery?.deliveryId !== 'string') continue;
    const type = text(delivery.eventType) || 'Unknown event';
    const hint = text(delivery.provider);
    const dedupe = `${hint}:${type}`;
    if (seen.has(dedupe)) continue; // newest first: one row per kind of event is enough
    seen.add(dedupe);
    items.push({ key: `event:${delivery.deliveryId}`, group: 'Event', label: type, hint, to: `/app/events?delivery=${encodeURIComponent(delivery.deliveryId)}` });
  }
  return items;
}

// Lower is better: 0 label starts with the query, 1 a word of it does, 2 label contains it, 3 only the hint contains it, -1 no match.
function score(item, query) {
  const label = item.label.toLowerCase();
  if (label.startsWith(query)) return 0;
  if (label.split(/[\s\-_/.]+/).some(word => word.startsWith(query))) return 1;
  if (label.includes(query)) return 2;
  return text(item.hint).toLowerCase().includes(query) ? 3 : -1;
}

export function filterItems(items, rawQuery) {
  const query = String(rawQuery ?? '').trim().slice(0, MAX_QUERY).toLowerCase();
  if (!query) return items.slice(0, MAX_RESULTS);
  return items
    .map((item, index) => ({ item, index, rank: score(item, query) }))
    .filter(entry => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, MAX_RESULTS)
    .map(entry => entry.item);
}
