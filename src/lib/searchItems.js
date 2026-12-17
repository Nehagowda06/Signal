// Top-bar search: what can be found and how a typed query is matched. Pure, no network; project names are untrusted text, rendered as text only.

export const MAX_RESULTS = 8;
export const MAX_QUERY = 100;

const EXTRA_PAGES = [
  { label: 'Settings', to: '/app/settings', hint: 'Keys, environments, recipients' },
  { label: 'New project', to: '/app/projects/new', hint: 'Connect another app' },
  { label: 'Docs', to: '/docs', hint: 'Guides and examples' },
];

/** pages = [{label, to}] (the sidebar), projects = [{id, name}]. */
export function buildItems(pages, projects) {
  const items = [];
  for (const page of pages) items.push({ key: `page:${page.to}`, group: 'Pages', label: page.label, to: page.to });
  for (const page of EXTRA_PAGES) {
    if (!items.some(item => item.to === page.to)) items.push({ key: `page:${page.to}`, group: 'Pages', label: page.label, hint: page.hint, to: page.to });
  }
  for (const project of projects) {
    if (typeof project?.id !== 'string' || typeof project?.name !== 'string') continue;
    items.push({ key: `project:${project.id}`, group: 'Projects', label: project.name, hint: 'Open project', to: '/app/overview', projectId: project.id });
  }
  return items;
}

// Lower is better: 0 starts with the query, 1 a word starts with it, 2 contains it, -1 no match.
function score(label, query) {
  const text = label.toLowerCase();
  if (text.startsWith(query)) return 0;
  if (text.split(/[\s\-_/.]+/).some(word => word.startsWith(query))) return 1;
  return text.includes(query) ? 2 : -1;
}

export function filterItems(items, rawQuery) {
  const query = String(rawQuery ?? '').trim().slice(0, MAX_QUERY).toLowerCase();
  if (!query) return items.slice(0, MAX_RESULTS);
  return items
    .map((item, index) => ({ item, index, rank: score(item.label, query) }))
    .filter(entry => entry.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, MAX_RESULTS)
    .map(entry => entry.item);
}
