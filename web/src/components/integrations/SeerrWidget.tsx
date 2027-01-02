import { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { api, ApiError, type SeerrStatus } from '../../api/client';
import { Surface } from '../layout/Page';
import { invalidateQuery, updateQueryData, useQuery } from '../../lib/query';
import { toast, toastError } from '../../lib/toast';

const KEY = '/api/seerr/requests';

export function SeerrWidget() {
  const { data, error } = useQuery<SeerrStatus>(KEY, () => api.get(KEY), { refetchInterval: 60_000 });

  const { hasPermission } = useAuth();
  const [busy, setBusy] = useState<number | null>(null);
  const notSetUp = error instanceof ApiError && error.status === 404;

  const approve = async ({ id, title }: SeerrStatus['pendingItems'][number]) => {
    setBusy(id);
    try {
      await api.post(`${KEY}/${id}/approve`, {}, 15_000);
      updateQueryData<SeerrStatus>(KEY, (now) => now.pendingItems.some((item) => item.id === id)
        ? { ...now, pending: now.pending - 1, approved: now.approved + 1, pendingItems: now.pendingItems.filter((item) => item.id !== id) }
        : now);
      toast(`Approved ${title}`, 'success');
    } catch (reason) {
      toastError(reason, 'Could not approve it. Try again.');
    } finally {
      setBusy(null);
      invalidateQuery(KEY);
    }
  };

  return (
    <Surface className="min-w-0 overflow-hidden">
      <header className="space-y-4 p-4 sm:p-5">
        <h2 className="text-xl font-semibold text-ink">Media requests</h2>
        {error ? <p role="status" className="text-sm text-ink-muted">{notSetUp ? `Media requests are not set up.${hasPermission('settings.edit') ? ' Add Overseerr in Settings › Integrations.' : ''}` : 'Could not read media requests. Horizon keeps trying.'}</p> : !data ? (
          <p role="status" className="text-sm text-ink-muted">Checking requests…</p>
        ) : (
          <dl className={`grid divide-x divide-border-subtle rounded-control border border-border-subtle bg-canvas/55 ${data.total === undefined ? 'grid-cols-2' : 'grid-cols-3'}`}>
            <div className="px-2.5 py-2 sm:px-4">
              <dt className="text-xs text-ink-muted">Pending</dt>
              <dd className={`text-2xl font-semibold tabular-nums ${data.pending > 0 ? 'text-highlight' : 'text-ink'}`}>{data.pending}</dd>
            </div>
            <div className="px-2.5 py-2 sm:px-4">
              <dt className="text-xs text-ink-muted">Approved</dt>
              <dd className="text-2xl font-semibold tabular-nums text-ink">{data.approved}</dd>
            </div>
            {data.total !== undefined && (
              <div className="px-2.5 py-2 sm:px-4">
                <dt className="text-xs text-ink-muted">Total</dt>
                <dd className="text-2xl font-semibold tabular-nums text-ink">{data.total}</dd>
              </div>
            )}
          </dl>
        )}
      </header>
      {!error && data && (
        <>
          <h3 className="border-y border-border-subtle bg-panel-raised/45 px-4 py-3 text-xs font-semibold text-ink-muted sm:px-5">Pending requests</h3>
          {data.pendingItems?.length ? (
            <ul className="divide-y divide-border-subtle">
              {data.pendingItems.map((item) => (
                <li key={item.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
                  <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-lg bg-highlight/10 text-highlight">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                      {item.mediaType === 'movie' ? <path d="M4 10h16v10H4zM4 10l-1-4 15-4 1 4-15 4m4-5 3 3m2-4 3 3" /> : <path d="M3 6h18v12H3zM8 22h8m-4-4v4" />}
                    </svg>
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-ink">{item.title}</p>
                    <p className="break-words text-xs text-ink-muted">{item.requestedBy || (item.mediaType === 'movie' ? 'Movie' : 'Series')}</p>
                  </div>
                  {hasPermission('settings.edit') && (
                    <button type="button" className="hz-button hz-button--primary shrink-0" aria-label={`Approve ${item.title}`} disabled={busy !== null} onClick={() => approve(item)}>{busy === item.id ? 'Approving…' : 'Approve'}</button>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="p-4 text-sm text-ink-muted sm:px-5">{data.pending ? 'Request details are unavailable.' : 'No requests are waiting for approval.'}</p>}
        </>
      )}
    </Surface>
  );
}
