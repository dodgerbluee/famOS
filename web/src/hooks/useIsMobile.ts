import { useCallback, useSyncExternalStore } from 'react';

const queries = new Map<string, MediaQueryList>();

function listFor(query: string) {
  const list = queries.get(query) ?? window.matchMedia(query);
  queries.set(query, list);
  return list;
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((changed: () => void) => {
    const list = listFor(query);
    list.addEventListener('change', changed);
    return () => list.removeEventListener('change', changed);
  }, [query]);
  return useSyncExternalStore(subscribe, () => listFor(query).matches);
}

export function useIsMobile(): boolean {
  return !useMediaQuery('(min-width: 768px)');
}
