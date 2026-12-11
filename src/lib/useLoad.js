import { useEffect, useRef, useState } from 'react';

/**
 * Load on mount and whenever `deps` change. Data of earlier deps is never shown for the current ones (switching
 * environment must not flash the other environment's rows). `reload` keeps what is on screen while it refreshes.
 */
export function useLoad(load, deps) {
  const key = JSON.stringify(deps);
  const [state, setState] = useState({ key: null, data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState(current => ({ ...current, error: null, loading: true }));
    load().then(
      data => { if (live) setState({ key, data, error: null, loading: false }); },
      error => { if (live) setState({ key, data: null, error, loading: false }); },
    );
    return () => { live = false; };
  }, [key, tick]);
  const fresh = state.key === key;
  return {
    data: fresh ? state.data : null,
    error: fresh ? state.error : null,
    loading: !fresh || state.loading,
    reload: () => setTick(value => value + 1),
  };
}

/** Keyset list: first page like useLoad, `loadMore` appends the next one. */
export function usePages(fetchPage, deps) {
  const generation = useRef(0);
  const first = useLoad(() => {
    generation.current += 1;
    return fetchPage(undefined);
  }, deps);
  const [more, setMore] = useState({ generation: 0, items: [], next: null, error: null, loading: false });
  const current = more.generation === generation.current;
  const items = [...(first.data?.items ?? []), ...(current ? more.items : [])];
  const next = current ? more.next : first.data?.nextCursor ?? null;

  const loadMore = () => {
    const mine = generation.current;
    setMore(state => ({ generation: mine, items: state.generation === mine ? state.items : [], next, error: null, loading: true }));
    fetchPage(next).then(
      page => { if (mine === generation.current) setMore(state => ({ generation: mine, items: [...state.items, ...page.items], next: page.nextCursor, error: null, loading: false })); },
      error => { if (mine === generation.current) setMore(state => ({ ...state, error, loading: false })); },
    );
  };

  return {
    items,
    next,
    loadMore,
    loading: first.loading || (current && more.loading),
    error: first.error ?? (current ? more.error : null),
    reload: first.reload,
    loaded: first.data !== null,
  };
}
