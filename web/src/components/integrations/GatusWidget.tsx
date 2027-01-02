import { useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, type GatusStatus } from '../../api/client';
import { Surface } from '../layout/Page';
import { useQuery } from '../../lib/query';
import { useAuth } from '../../contexts/AuthContext';

const states = [
  { key: 'healthy', label: 'Operational', color: 'text-positive', dot: 'bg-positive', order: 2 },
  { key: 'unstable', label: 'Unstable', color: 'text-warning', dot: 'bg-warning', order: 1 },
  { key: 'failing', label: 'Down', color: 'text-negative', dot: 'bg-negative', order: 0 },
] as const;
const byStatus = Object.fromEntries(states.map(state => [state.key, state])) as Record<GatusStatus['services'][number]['status'], typeof states[number]>;

export function GatusWidget() {
  const { data, error } = useQuery<GatusStatus>('/api/gatus/status', () => api.get('/api/gatus/status'), { refetchInterval: 60_000 });
  const { hasPermission } = useAuth();
  const notSetUp = error instanceof ApiError && error.status === 404;
  const [filter, setFilter] = useState<GatusStatus['services'][number]['status'] | 'issues' | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [pageSize, setPageSize] = useState(1);
  const [pageStart, setPageStart] = useState(0);
  const services = (data?.services ?? [])
    .filter(service => filter === 'issues' ? service.status !== 'healthy' : filter === null || service.status === filter)
    .sort((a, b) => byStatus[a.status].order - byStatus[b.status].order || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));

  const pageCount = Math.ceil(services.length / pageSize);
  const page = Math.min(Math.floor(pageStart / pageSize), Math.max(0, pageCount - 1));
  const start = page * pageSize;

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const list = listRef.current;
    if (!viewport || !list) return;
    const update = () => {
      const style = window.getComputedStyle(list);
      const columns = style.gridTemplateColumns.split(' ').length;
      const rowHeight = parseFloat(style.gridAutoRows);
      const gap = parseFloat(style.rowGap);
      const rows = Math.max(1, Math.floor((viewport.clientHeight + gap) / (rowHeight + gap)));
      setPageSize(columns * rows);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [data, error, filter]);

  function toggleFilter(next: typeof filter) {
    setFilter(filter === next ? null : next);
    setPageStart(0);
  }

  return (
    <Surface className={`flex min-h-0 min-w-0 flex-col overflow-hidden ${error ? '' : 'md:h-full'}`}>
      <div className="shrink-0 space-y-2.5 p-3 sm:px-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-ink">Services</h2>
          {data && !error && <span className="text-xs text-ink-muted">{data.total} monitored</span>}
        </header>
        {error ? <p role="status" className="text-sm text-ink-muted">{notSetUp ? `Service status is not set up.${hasPermission('settings.edit') ? ' Add Gatus in Settings › Integrations.' : ''}` : 'Could not read the status of your services. Horizon keeps trying.'}</p> : !data ? (
          <p role="status" className="text-sm text-ink-muted">Checking services…</p>
        ) : (
          <>
            <div role="group" aria-label="Service status filters" className="grid grid-cols-3 divide-x divide-border-subtle overflow-hidden rounded-control border border-border-subtle bg-canvas/55">
              {states.map(state => (
                <button key={state.key} type="button" aria-pressed={filter === state.key} onClick={() => toggleFilter(state.key)} className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2 text-left hover:bg-panel-hover aria-pressed:bg-brand/15 sm:px-4">
                  <span className="text-xs text-ink-muted">{state.label}</span>
                  <strong className={`text-5xl font-extralight tracking-tighter tabular-nums ${state.color}`}>{data[state.key]}</strong>
                </button>
              ))}
            </div>
            {data.total > 0 && (
              <div aria-hidden="true" className="flex h-1.5 gap-px overflow-hidden rounded-full bg-panel-hover">
                {states.filter(state => data[state.key] > 0).map(state => (
                  <i key={state.key} className={state.dot} style={{ flexGrow: data[state.key] }} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
      {!error && data && (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-y border-border-subtle bg-panel-raised/45 px-3 py-1 sm:px-4">
            <h3 className="text-xs font-semibold text-ink-muted">Service health</h3>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-pressed={filter === 'issues'}
                onClick={() => toggleFilter('issues')}
                className="min-h-9 rounded-control px-2.5 text-xs font-medium text-ink-muted hover:bg-panel-hover aria-pressed:bg-brand/15 aria-pressed:text-brand-soft"
              >
                Issues only
              </button>
              {services.length > 0 && (
                <>
                  <span className="px-1 text-xs tabular-nums text-ink-muted" aria-live="polite">{page + 1} / {pageCount}</span>
                  <button type="button" aria-label="Previous services" disabled={page === 0} onClick={() => setPageStart(start - pageSize)} className="grid size-9 place-items-center rounded-control border border-border-subtle text-lg disabled:opacity-35">‹</button>
                  <button type="button" aria-label="Next services" disabled={page + 1 >= pageCount} onClick={() => setPageStart(start + pageSize)} className="grid size-9 place-items-center rounded-control border border-border-subtle text-lg disabled:opacity-35">›</button>
                </>
              )}
            </div>
          </div>
          {services.length ? (
            <div ref={viewportRef} role="region" aria-label="Monitored services" className="h-[clamp(3.75rem,45dvh,27rem)] overflow-clip md:h-auto md:min-h-[3.75rem] md:flex-1">
              <ul ref={listRef} className="grid auto-rows-[3.75rem] grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-px">
                {services.slice(start, start + pageSize).map(service => {
                  const state = byStatus[service.status];
                  return (
                    <li key={`${service.group}:${service.name}`} className="flex min-w-0 items-center justify-between gap-2 px-3 py-1 shadow-[1px_0_var(--color-border-subtle),0_1px_var(--color-border-subtle)]">
                      <div className="min-w-0">
                        <p title={service.name} className="line-clamp-2 break-words text-sm font-medium leading-tight text-ink">{service.name}</p>
                        {service.group && <p title={service.group} className="truncate text-xs text-ink-muted">{service.group}</p>}
                      </div>
                      <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${state.color}`}>
                        <i aria-hidden="true" className={`size-1.5 rounded-full ${state.dot}`} />
                        {state.label}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : <p className="p-4 text-sm text-ink-muted sm:px-5">{filter ? 'No services match this status.' : 'No services are being monitored.'}</p>}
        </>
      )}
    </Surface>
  );
}
