import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Command, Search } from 'lucide-react';
import { useProjects } from '../context/AppContext';
import { buildItems, filterItems, MAX_QUERY } from '../lib/searchItems';

const isMac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || '');

// Searches pages and the user's own projects, which are already loaded. No request is made while typing.
export default function TopSearch({ pages }) {
  const navigate = useNavigate();
  const { projects, selectProject } = useProjects();
  const wrapRef = useRef(null);
  const inputRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const results = useMemo(() => filterItems(buildItems(pages, projects), query), [pages, projects, query]);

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
    navigate(item.to);
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  const onInputKey = event => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive(i => (i + 1) % Math.max(results.length, 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => (i - 1 + Math.max(results.length, 1)) % Math.max(results.length, 1)); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(results[active]); }
    else if (event.key === 'Escape') { setOpen(false); inputRef.current?.blur(); }
  };

  return <div className="top-search" ref={wrapRef}>
    <Search size={14}/>
    <input ref={inputRef} value={query} maxLength={MAX_QUERY} placeholder="Search anything" aria-label="Search pages and projects" role="combobox" aria-expanded={open} aria-controls="top-search-list" autoComplete="off"
      onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }} onKeyDown={onInputKey}/>
    <kbd>{isMac() ? <><Command size={10}/> K</> : 'Ctrl K'}</kbd>
    {open && <div className="search-menu" id="top-search-list" role="listbox">
      {results.length === 0 && <p className="search-empty">Nothing matches "{query.trim()}"</p>}
      {results.map((item, index) => <button key={item.key} type="button" role="option" aria-selected={index === active} className={index === active ? 'is-active' : ''}
        onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => choose(item)}>
        <span>{item.label}</span><small>{item.hint || item.group}</small>
      </button>)}
    </div>}
  </div>;
}
