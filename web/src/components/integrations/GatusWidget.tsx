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
  const [issuesOnly, setIssuesOnly] = useState(false);
  const services = (data?.services ?? [])
    .filter(service => !issuesOnly || service.status !== 'healthy')
    .sort((a, b) => byStatus[a.status].order - byStatus[b.status].order || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));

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
            <dl className="grid grid-cols-3 divide-x divide-border-subtle overflow-hidden rounded-control border border-border-subtle bg-canvas/55">
              {states.map(state => (
                <div key={state.key} className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2 sm:px-4">
                  <dt className="text-xs text-ink-muted">{state.label}</dt>
                  <dd className={`text-2xl font-semibold tabular-nums ${state.color}`}>{data[state.key]}</dd>
                </div>
              ))}
            </dl>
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
              aria-pressed={issuesOnly}
              onClick={() => setIssuesOnly(value => !value)}
              className="min-h-9 rounded-control px-2.5 text-xs font-medium text-ink-muted hover:bg-panel-hover aria-pressed:bg-brand/15 aria-pressed:text-brand-soft"
            >
              Issues only
            </button>
          </div>
          {services.length ? (
            <ul className="divide-y divide-border-subtle">
              {services.map(service => {
                const state = byStatus[service.status];
                return (
                  <li key={`${service.group}:${service.name}`} className="flex items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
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
          ) : <p className="p-4 text-sm text-ink-muted sm:px-5">{issuesOnly ? 'No service issues.' : 'No services are being monitored.'}</p>}
        </>
      )}
    </Surface>
  );
}
