import { useCallback, useEffect, useRef, useState } from 'react';

interface Entry {
  data: unknown;
  error: Error | null;
  updatedAt: number;
  promise: Promise<unknown> | null;
  listeners: Set<() => void>;
}

const store = new Map<string, Entry>();

export function clearQueryCache() {
  store.clear();
}

function getEntry(key: string): Entry {
  let entry = store.get(key);
  if (!entry) {
    entry = { data: undefined, error: null, updatedAt: 0, promise: null, listeners: new Set() };
    store.set(key, entry);
  }
  return entry;
}

function notify(entry: Entry) {
  entry.listeners.forEach((listener) => listener());
}

export function setQueryData<T>(key: string, data: T) {
  const entry = getEntry(key);
  entry.data = data;
  entry.error = null;
  entry.updatedAt = Date.now();
  notify(entry);
}

export function setQueryError(key: string, error: Error) {
  const entry = getEntry(key);
  entry.error = error;
  notify(entry);
}

export function getQueryData<T>(key: string): T | undefined {
  return store.get(key)?.data as T | undefined;
}

export function invalidateQuery(key: string) {
  const entry = store.get(key);
  if (!entry) return;
  entry.updatedAt = 0;
  notify(entry);
}

export function invalidateQueriesWithPrefix(prefix: string) {
  for (const key of store.keys()) {
    if (key === prefix || key.startsWith(prefix)) {
      invalidateQuery(key);
    }
  }
}

/** Drop outdated data and ignore any response already in flight for these keys. */
export function discardQueries(matches: (key: string) => boolean) {
  for (const [key, entry] of store) {
    if (!matches(key)) continue;
    entry.data = undefined;
    entry.error = null;
    entry.updatedAt = 0;
    entry.promise = null;
    notify(entry);
  }
}

/** Fill a cache key without marking it fresh, so useQuery can paint immediately and still refetch. */
export function seedQueryData<T>(key: string, data: T) {
  const entry = getEntry(key);
  if (entry.data !== undefined) return;
  entry.data = data;
  entry.error = null;
  notify(entry);
}

export function invalidateAllQueries() {
  for (const key of store.keys()) {
    invalidateQuery(key);
  }
}

export function useQuery<T>(
  key: string | null,
  fetcher: () => Promise<T>,
  opts?: { staleTime?: number; enabled?: boolean; refetchInterval?: number },
) {
  const staleTime = opts?.staleTime ?? 15_000;
  const enabled = opts?.enabled ?? true;
  const refetchInterval = opts?.refetchInterval ?? 0;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const [, bump] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!key) return;
    const entry = getEntry(key);
    const listener = () => {
      bump((n) => n + 1);
      setTick((n) => n + 1);
    };
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }, [key]);

  useEffect(() => {
    if (!key || !enabled) return;
    const entry = getEntry(key);
    const fresh = (entry.data !== undefined || entry.error !== null) && Date.now() - entry.updatedAt < staleTime;
    if (fresh || entry.promise) return;
    const promise = fetcherRef.current()
      .then((data) => {
        if (entry.promise !== promise) return;
        entry.data = data;
        entry.error = null;
        entry.updatedAt = Date.now();
        entry.promise = null;
        notify(entry);
        return data;
      })
      .catch((err) => {
        if (entry.promise !== promise) return;
        entry.error = err instanceof Error ? err : new Error(String(err));
        entry.updatedAt = Date.now();
        entry.promise = null;
        notify(entry);
      });
    entry.promise = promise;
  }, [key, enabled, staleTime, tick]);

  const entry = key ? store.get(key) : undefined;
  const refetch = useCallback(() => {
    if (!key) return;
    invalidateQuery(key);
    bump((n) => n + 1);
  }, [key]);

  useEffect(() => {
    if (!key || !enabled || refetchInterval <= 0) return;
    const timer = window.setInterval(refetch, refetchInterval);
    return () => window.clearInterval(timer);
  }, [key, enabled, refetchInterval, refetch]);

  return {
    data: (entry?.data as T | undefined),
    error: entry?.error ?? null,
    loading: Boolean(key && enabled && entry?.data === undefined && !entry?.error),
    refetch,
  };
}
