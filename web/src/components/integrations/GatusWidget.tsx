import { useState } from 'react';
import { api, type GatusStatus } from '../../api/client';
import { Surface } from '../layout/Page';
import { useQuery } from '../../lib/query';

const states = [
  { key: 'healthy', label: 'Operational', color: 'text-positive', dot: 'bg-positive', order: 2 },
  { key: 'unstable', label: 'Unstable', color: 'text-warning', dot: 'bg-warning', order: 1 },
  { key: 'failing', label: 'Down', color: 'text-negative', dot: 'bg-negative', order: 0 },
] as const;
const byStatus = Object.fromEntries(states.map(state => [state.key, state])) as Record<GatusStatus['services'][number]['status'], typeof states[number]>;

export function GatusWidget() {
  const { data, error } = useQuery<GatusStatus>('/api/gatus/status', () => api.get('/api/gatus/status'), { refetchInterval: 60_000 });
  const [filter, setFilter] = useState<GatusStatus['services'][number]['status'] | 'issues' | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const services = (data?.services ?? [])
    .filter(service => filter === 'issues' ? service.status !== 'healthy' : filter === null || service.status === filter)
    .sort((a, b) => byStatus[a.status].order - byStatus[b.status].order || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));

  const rowsPerPage = 12;
  const lastPage = Math.max(0, Math.ceil(services.length / rowsPerPage) - 1);
  const page = Math.min(pageIndex, lastPage);
  const pageServices = services.slice(page * rowsPerPage, (page + 1) * rowsPerPage);

  function toggleFilter(next: typeof filter) {
    setFilter(filter === next ? null : next);
    setPageIndex(0);
  }

  return (
    <Surface className="min-w-0 overflow-hidden">
      <div className="space-y-4 p-4 sm:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-ink">Services</h2>
          {data && !error && <span className="text-xs text-ink-muted">{data.total} monitored</span>}
        </header>
        {error ? <p role="status" className="text-sm text-ink-muted">{error.message}</p> : !data ? (
          <p role="status" className="text-sm text-ink-muted">Checking services…</p>
        ) : (
          <>
            <div role="group" aria-label="Service status filters" className="grid grid-cols-3 divide-x divide-border-subtle overflow-hidden rounded-control border border-border-subtle bg-canvas/55">
              {states.map(state => (
                <button key={state.key} type="button" aria-pressed={filter === state.key} onClick={() => toggleFilter(state.key)} className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2 text-left hover:bg-panel-hover aria-pressed:bg-brand/15 sm:px-4">
                  <span className="text-xs text-ink-muted">{state.label}</span>
                  <strong className={`text-2xl font-semibold tabular-nums ${state.color}`}>{data[state.key]}</strong>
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
          <div className="flex items-center justify-between gap-3 border-y border-border-subtle bg-panel-raised/45 px-4 py-1.5 sm:px-5">
            <h3 className="text-xs font-semibold text-ink-muted">Service health</h3>
            <button
              type="button"
              aria-pressed={filter === 'issues'}
              onClick={() => toggleFilter('issues')}
              className="min-h-9 rounded-control px-2.5 text-xs font-medium text-ink-muted hover:bg-panel-hover aria-pressed:bg-brand/15 aria-pressed:text-brand-soft"
            >
              Issues only
            </button>
          </div>
          {services.length ? (
            <ul className="grid grid-cols-1 gap-px bg-border-subtle sm:grid-cols-2 xl:grid-cols-3">
              {pageServices.map(service => {
                const state = byStatus[service.status];
                return (
                  <li key={`${service.group}:${service.name}`} className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 bg-panel px-3 py-2">
                    <div className="min-w-0">
                      <p className="break-words text-sm font-medium text-ink">{service.name}</p>
                      {service.group && <p className="break-words text-xs text-ink-muted">{service.group}</p>}
                    </div>
                    <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${state.color}`}>
                      <i aria-hidden="true" className={`size-1.5 rounded-full ${state.dot}`} />
                      {state.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : <p className="p-4 text-sm text-ink-muted sm:px-5">{filter ? 'No services match this status.' : 'No services are being monitored.'}</p>}
          {lastPage > 0 && (
            <div className="flex items-center justify-between border-t border-border-subtle px-3 py-1.5 text-xs text-ink-muted">
              <span>{page * rowsPerPage + 1}–{Math.min(services.length, (page + 1) * rowsPerPage)} of {services.length}</span>
              <div className="flex gap-1">
                <button type="button" aria-label="Previous services" disabled={page === 0} onClick={() => setPageIndex(page - 1)} className="grid size-9 place-items-center rounded-control border border-border-subtle text-lg disabled:opacity-35">‹</button>
                <button type="button" aria-label="Next services" disabled={page === lastPage} onClick={() => setPageIndex(page + 1)} className="grid size-9 place-items-center rounded-control border border-border-subtle text-lg disabled:opacity-35">›</button>
              </div>
            </div>
          )}
        </>
      )}
    </Surface>
  );
}
