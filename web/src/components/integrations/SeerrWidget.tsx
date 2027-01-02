import { useState } from 'react';
import { api, ApiError, type SeerrStatus } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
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
    <section className="lab-card" aria-labelledby="lab-requests">
      <h2 id="lab-requests">Media requests</h2>
      {error ? <p role="status" className="mt-2 text-ink-muted">{notSetUp ? `Media requests are not set up.${hasPermission('settings.edit') ? ' Add Overseerr in Settings › Integrations.' : ''}` : 'Could not read media requests. Horizon keeps trying.'}</p>
        : !data ? <p role="status" className="mt-2 text-ink-muted">Checking requests…</p> : (
          <>
            <p className="mb-4 text-ink-muted">{data.pending} pending, {data.approved} approved{data.total !== undefined && `, ${data.total} in total`}</p>
            {data.pendingItems?.length ? (
              <ul className="lab-requests">
                {data.pendingItems.map((item) => (
                  <li key={item.id}>
                    <span><b>{item.title}</b><small>{item.mediaType === 'movie' ? 'Movie' : 'Series'}{item.requestedBy && `, asked by ${item.requestedBy}`}</small></span>
                    {hasPermission('settings.edit')
                      ? <button type="button" className="hz-button hz-button--primary shrink-0" aria-label={`Approve ${item.title}`} disabled={busy !== null} onClick={() => approve(item)}>{busy === item.id ? 'Approving…' : 'Approve'}</button>
                      : <em>Pending</em>}
                  </li>
                ))}
              </ul>
            ) : <p>{data.pending ? 'Request details are unavailable.' : 'No requests are waiting for approval.'}</p>}
          </>
        )}
    </section>
  );
}
