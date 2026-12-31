import { useCallback, useEffect, useRef, useState } from 'react';

interface Entry {
  data: unknown;
  error: Error | null;
  updatedAt: number;
  promise: Promise<unknown> | null;
  /** Something changed while a request was already on its way, so its answer may be old. */
  outdated: boolean;
  /** Requests in a row that got no answer, or one that the server had failed. */
  unanswered: number;
  listeners: Set<() => void>;
  /** When a page last showed or filled it. */
  usedAt: number;
}

const store = new Map<string, Entry>();

// A wall screen stays open for weeks and asks for other days every day.
const KEEP_UNUSED = 60 * 60_000;

/** Forgets everything, for another person. What is on screen is fetched again. */
export function clearQueryCache() {
  dropUnused();
  discardQueries(() => true);
}

/** Asks for everything on screen again, for the same person with other permissions. */
export function refreshQueryCache() {
  dropUnused();
  invalidateAllQueries();
}

function dropUnused() {
  for (const [key, entry] of store) if (entry.listeners.size === 0) store.delete(key);
}

function getEntry(key: string): Entry {
  let entry = store.get(key);
  if (!entry) {
    for (const [old, { listeners, promise, usedAt }] of store) {
      if (listeners.size === 0 && !promise && Date.now() - usedAt > KEEP_UNUSED) store.delete(old);
    }
    entry = { data: undefined, error: null, updatedAt: 0, promise: null, outdated: false, unanswered: 0, listeners: new Set(), usedAt: Date.now() };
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
  entry.updatedAt = entry.usedAt = Date.now();
  notify(entry);
}

export function getQueryData<T>(key: string): T | undefined {
  return store.get(key)?.data as T | undefined;
}

export function invalidateQuery(key: string) {
  const entry = store.get(key);
  if (!entry) return;
  entry.updatedAt = 0;
  entry.outdated = entry.promise !== null;
  notify(entry);
}

export function invalidateQueriesWithPrefix(prefix: string) {
  for (const key of store.keys()) {
    if (key === prefix || key.startsWith(prefix)) {
      invalidateQuery(key);
    }
  }
}

/**
 * Show a change at once, before the server confirms it. A request already on its
 * way is ignored, since it may predate the change. Invalidate the key afterwards.
 */
export function updateQueryData<T>(key: string, change: (data: T) => T) {
  const entry = store.get(key);
  if (!entry || entry.data === undefined) return;
  entry.data = change(entry.data as T);
  if (entry.promise) {
    entry.promise = null;
    entry.outdated = false;
  }
  notify(entry);
}

/** Drop outdated data and ignore any response already in flight for these keys. */
export function discardQueries(matches: (key: string) => boolean) {
  for (const [key, entry] of store) {
    if (!matches(key)) continue;
    entry.data = undefined;
    entry.error = null;
    entry.updatedAt = 0;
    entry.promise = null;
    entry.outdated = false;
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
  useEffect(() => { fetcherRef.current = fetcher; });
  const [, bump] = useState(0);
  const [tick, setTick] = useState(0);
  const entry = key ? store.get(key) : undefined;
  // Read while drawing, as the entry itself changes when an answer comes in.
  const [data, error] = [entry?.data as T | undefined, entry?.error ?? null];
  const shown = useRef<{ data: unknown; error: Error | null }>(null);
  useEffect(() => { shown.current = { data, error }; });

  useEffect(() => {
    if (!key) return;
    const entry = getEntry(key);
    const listener = () => {
      bump((n) => n + 1);
      setTick((n) => n + 1);
    };
    entry.listeners.add(listener);
    // An answer to another part of the page can come in after this one was drawn and
    // before it listens. Without a second look it would show "Loading" for good.
    if (entry.data !== shown.current?.data || entry.error !== shown.current?.error) bump((n) => n + 1);
    return () => {
      entry.listeners.delete(listener);
      entry.usedAt = Date.now();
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
        entry.unanswered = 0;
        entry.updatedAt = entry.outdated ? 0 : Date.now();
        entry.outdated = false;
        entry.promise = null;
        notify(entry);
        return data;
      })
      .catch((err) => {
        if (entry.promise !== promise) return;
        entry.error = err instanceof Error ? err : new Error(String(err));
        // No longer allowed: what was loaded before must not stay on screen.
        const status = (err as { status?: number })?.status;
        if (status === 403) entry.data = undefined;
        entry.unanswered = status && status < 500 ? 0 : entry.unanswered + 1;
        entry.updatedAt = Date.now();
        entry.outdated = false;
        entry.promise = null;
        notify(entry);
      });
    entry.promise = promise;
  }, [key, enabled, staleTime, tick]);

  const refetch = useCallback(() => {
    if (!key) return;
    invalidateQuery(key);
    bump((n) => n + 1);
  }, [key]);

  // The network or the server was away for a moment: ask again soon, then less and less often.
  const unanswered = entry?.error ? entry.unanswered : 0;
  useEffect(() => {
    if (!key || !enabled || unanswered === 0) return;
    const again = window.setTimeout(refetch, Math.min(60_000, 2_500 * 2 ** unanswered));
    return () => window.clearTimeout(again);
  }, [key, enabled, unanswered, refetch]);

  useEffect(() => {
    if (!key || !enabled || refetchInterval <= 0) return;
    const timer = window.setInterval(refetch, refetchInterval);
    return () => window.clearInterval(timer);
  }, [key, enabled, refetchInterval, refetch]);

  return {
    data,
    error,
    loading: Boolean(key && enabled && data === undefined && !error),
    refetch,
  };
}
