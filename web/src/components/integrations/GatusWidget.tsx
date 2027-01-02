import { api, ApiError, type GatusStatus } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useQuery } from '../../lib/query';

type Service = GatusStatus['services'][number];

const LABELS = { failing: 'Down', unstable: 'Unstable', healthy: 'Up' };

function headline({ total, healthy }: GatusStatus) {
  if (healthy === total) return total === 1 ? 'Your service is up' : `All ${total} services are up`;
  const troubled = total - healthy;
  return `${troubled} of ${total} services ${troubled === 1 ? 'needs' : 'need'} a look`;
}

/** Services by the group they have in Gatus, by name. Those without one come last. */
function byGroup(services: Service[]) {
  const groups = new Map<string, Service[]>();
  for (const service of [...services].sort((a, b) => a.name.localeCompare(b.name))) {
    groups.set(service.group, [...groups.get(service.group) ?? [], service]);
  }
  return [...groups].sort(([a], [b]) => Number(!a) - Number(!b) || a.localeCompare(b));
}

export function GatusWidget() {
  const { data, error } = useQuery<GatusStatus>('/api/gatus/status', () => api.get('/api/gatus/status'), { refetchInterval: 60_000 });
  const { hasPermission } = useAuth();

  if (error || !data || !data.total) {
    const notSetUp = error instanceof ApiError && error.status === 404;
    return (
      <section className="lab-services" aria-labelledby="lab-services">
        <h2 id="lab-services">Services</h2>
        <p role="status" className="text-ink-muted">
          {notSetUp ? `Service status is not set up.${hasPermission('settings.edit') ? ' Add Gatus in Settings › Integrations.' : ''}`
            : error ? 'Could not read the status of your services. Horizon keeps trying.'
              : data ? 'No services are being monitored.' : 'Checking services…'}
        </p>
      </section>
    );
  }

  const troubled = data.services.filter((service) => service.status !== 'healthy')
    .sort((a, b) => a.status.localeCompare(b.status) || a.name.localeCompare(b.name));
  const groups = byGroup(data.services);

  return (
    <section className="lab-services" aria-labelledby="lab-services">
      <h2 id="lab-services" className="lab-headline" data-ok={troubled.length === 0}>{headline(data)}</h2>
      {troubled.length > 0 && (
        <ul className="lab-troubled" aria-label="Needs a look">
          {troubled.map((service) => (
            <li key={`${service.group}:${service.name}`} data-status={service.status}>
              <span><b>{service.name}</b>{service.group && <small>{service.group}</small>}</span>
              <em>{LABELS[service.status]}</em>
            </li>
          ))}
        </ul>
      )}
      <div className="lab-groups">
        {groups.map(([group, services]) => {
          const up = services.filter((service) => service.status === 'healthy').length;
          const title = group || (groups.length > 1 ? 'Other' : 'Services');
          return (
            <section key={group} className="lab-card" aria-label={title}>
              <h3>{title}<small>{up === services.length ? `${up} up` : `${up} of ${services.length} up`}</small></h3>
              <ul>
                {services.map((service) => (
                  <li key={service.name} data-status={service.status}><i aria-hidden="true" />{service.name}<span className="sr-only">, {LABELS[service.status]}</span></li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </section>
  );
}
