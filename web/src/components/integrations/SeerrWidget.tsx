import { api, ApiError, type SeerrStatus } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useQuery } from '../../lib/query';

export function SeerrWidget() {
  const { data, error } = useQuery<SeerrStatus>('/api/seerr/requests', () => api.get('/api/seerr/requests'), { refetchInterval: 60_000 });
  const { hasPermission } = useAuth();
  const notSetUp = error instanceof ApiError && error.status === 404;

  return (
    <section className="lab-card" aria-labelledby="lab-requests">
      <h2 id="lab-requests">Media requests</h2>
      {error ? <p role="status" className="mt-2 text-ink-muted">{notSetUp ? `Media requests are not set up.${hasPermission('settings.edit') ? ' Add Overseerr in Settings › Integrations.' : ''}` : 'Could not read media requests. Horizon keeps trying.'}</p>
        : !data ? <p role="status" className="mt-2 text-ink-muted">Checking requests…</p> : (
          <>
            <p className="mb-4 text-ink-muted">{data.pending} pending, {data.approved} approved{data.total !== undefined && `, ${data.total} in total`}</p>
            {data.pendingItems?.length ? (
              <ul className="lab-requests">
                {data.pendingItems.map((item, index) => (
                  <li key={`${item.title}:${index}`}>
                    <span><b>{item.title}</b><small>{item.mediaType === 'movie' ? 'Movie' : 'Series'}{item.requestedBy && `, asked by ${item.requestedBy}`}</small></span>
                    <em>Pending</em>
                  </li>
                ))}
              </ul>
            ) : <p>{data.pending ? 'Request details are unavailable.' : 'No requests are waiting for approval.'}</p>}
          </>
        )}
    </section>
  );
}
