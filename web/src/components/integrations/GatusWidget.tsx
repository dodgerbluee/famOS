import { useState } from 'react';
import { api, ApiError, type GatusStatus } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useQuery } from '../../lib/query';

const STATES = {
  failing: { label: 'Failing', order: 0 },
  unstable: { label: 'Unstable', order: 1 },
  healthy: { label: 'Healthy', order: 2 },
};

/** "Backups is failing." or "3 services are failing." */
function sentence(names: string[], word: string) {
  return names.length === 1 ? `${names[0]} is ${word}.` : `${names.length} services are ${word}.`;
}

export function GatusWidget() {
  const { data, error } = useQuery<GatusStatus>('/api/gatus/status', () => api.get('/api/gatus/status'), { refetchInterval: 60_000 });
  const { hasPermission } = useAuth();
  const [issuesOnly, setIssuesOnly] = useState(false);
  const notSetUp = error instanceof ApiError && error.status === 404;
  const named = (status: GatusStatus['services'][number]['status']) => (data?.services ?? []).filter((service) => service.status === status).map((service) => service.name);
  const failing = named('failing');
  const unstable = named('unstable');
  const issues = failing.length + unstable.length;
  const services = (data?.services ?? [])
    .filter((service) => !issuesOnly || !issues || service.status !== 'healthy')
    .sort((a, b) => STATES[a.status].order - STATES[b.status].order || a.group.localeCompare(b.group) || a.name.localeCompare(b.name));

  return (
    <section className="lab-card" aria-labelledby="lab-services">
      <h2 id="lab-services" className={data && !error ? 'sr-only' : ''}>Services</h2>
      {error ? <p role="status" className="mt-2 text-ink-muted">{notSetUp ? `Service status is not set up.${hasPermission('settings.edit') ? ' Add Gatus in Settings › Integrations.' : ''}` : 'Could not read the status of your services. Horizon keeps trying.'}</p>
        : !data ? <p role="status" className="mt-2 text-ink-muted">Checking services…</p>
        : !data.total ? <p className="text-ink-muted">No services are being monitored.</p> : (
          <>
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <div className="lab-count">
                <strong>{data.healthy}</strong>
                <p>
                  of {data.total} services {data.healthy === 1 ? 'is' : 'are'} healthy.
                  {failing.length > 0 && <span className="block text-negative">{sentence(failing, 'failing')}</span>}
                  {unstable.length > 0 && <span className="block text-warning">{sentence(unstable, 'unstable')}</span>}
                </p>
              </div>
              {issues > 0 && <button type="button" className="hz-button" aria-pressed={issuesOnly} onClick={() => setIssuesOnly((value) => !value)}>Issues only</button>}
            </div>
            <ul className="lab-services">
              {services.map((service) => (
                <li key={`${service.group}:${service.name}`} data-status={service.status}>
                  <i aria-hidden="true" />
                  <span><b>{service.name}</b>{service.group && <small>{service.group}</small>}</span>
                  <em>{STATES[service.status].label}</em>
                </li>
              ))}
            </ul>
          </>
        )}
    </section>
  );
}
