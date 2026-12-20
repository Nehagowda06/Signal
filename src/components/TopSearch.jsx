import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Command, Search } from 'lucide-react';
import { useProjects } from '../context/AppContext';
import { api } from '../lib/api';
import { buildDataItems, buildItems, DATA_LIMIT, filterItems, MAX_QUERY } from '../lib/searchItems';

const isMac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || '');
const STALE_MS = 60_000;

/** Settings and guide cards live on one page: scroll to the one asked for once it has rendered. */
function scrollToCard(id) {
  let tries = 0;
  const timer = setInterval(() => {
    const target = document.getElementById(id);
    if (target) target.scrollIntoView({ block: 'start' });
    if (target || ++tries >= 10) clearInterval(timer);
  }, 100);
}

// Searches pages, settings, guides and projects at once, and the active project's monitors, incidents and recent events.
// Nothing is requested while typing: the project data is loaded once when the box opens (and again after a minute).
export default function TopSearch({ pages }) {
  const navigate = useNavigate();
  const { projects, selectProject, activeProject, environment } = useProjects();
  const wrapRef = useRef(null);
  const inputRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [data, setData] = useState({ key: '', at: 0, items: [], failed: false });
  const projectId = activeProject?.id ?? null;
  const dataKey = projectId ? `${projectId}:${environment}` : '';

  useEffect(() => {
    if (!open || !dataKey) return undefined;
    if (data.key === dataKey && Date.now() - data.at < STALE_MS) return undefined;
    let cancelled = false;
    const args = { projectId, env: environment };
    const paging = { limit: DATA_LIMIT };
    Promise.all([api.listMonitors({ ...args, query: paging }), api.listIncidents({ ...args, query: paging }), api.listDeliveries({ ...args, query: paging })])
      .then(([monitors, incidents, deliveries]) => {
        if (!cancelled) setData({ key: dataKey, at: Date.now(), failed: false, items: buildDataItems({ monitors: monitors.items, incidents: incidents.items, deliveries: deliveries.items }) });
      })
      .catch(() => { if (!cancelled) setData({ key: dataKey, at: Date.now(), failed: true, items: [] }); });
    return () => { cancelled = true; };
  }, [open, dataKey]);

  const current = data.key === dataKey ? data : { items: [], failed: false };
  const results = useMemo(() => filterItems([...buildItems(pages, projects), ...current.items], query), [pages, projects, current.items, query]);

  useEffect(() => {
    const onKey = event => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      }
    };
    const onOutside = event => { if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutside);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onOutside); };
  }, []);

  const choose = item => {
    if (!item) return;
    if (item.projectId) selectProject(item.projectId);
    navigate(item.hash ? `${item.to}#${item.hash}` : item.to);
    if (item.hash) scrollToCard(item.hash);
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  const count = Math.max(results.length, 1);
  const onInputKey = event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive(i => (i + 1) % count); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => (i - 1 + count) % count); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(results[active]); }
    else if (event.key === 'Escape') { setOpen(false); inputRef.current?.blur(); }
  };

  return <div className={`top-search ${open ? 'is-open' : ''}`} ref={wrapRef} onClick={event => { if (!event.target.closest('.search-menu')) inputRef.current?.focus(); }}>
    <Search size={14}/>
    <input ref={inputRef} value={query} maxLength={MAX_QUERY} placeholder="Search anything" aria-label="Search pages, projects, checks, incidents and events" role="combobox" aria-expanded={open} aria-controls="top-search-list" autoComplete="off"
      onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }} onKeyDown={onInputKey}/>
    <kbd>{isMac() ? <><Command size={10}/> K</> : 'Ctrl K'}</kbd>
    {open && <div className="search-menu" id="top-search-list" role="listbox">
      {results.length === 0 && <p className="search-empty">Nothing matches "{query.trim()}"</p>}
      {results.map((item, index) => <button key={item.key} type="button" role="option" aria-selected={index === active} className={index === active ? 'is-active' : ''}
        onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => choose(item)}>
        <span className="search-label">{item.label}</span>{item.hint && <i className="search-hint">{item.hint}</i>}<small>{item.group}</small>
      </button>)}
      {current.failed && <p className="search-empty">Could not load this project's checks, incidents and events. Pages still work.</p>}
    </div>}
  </div>;
}
