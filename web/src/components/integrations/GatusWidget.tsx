import { api, ApiError, type GatusStatus } from '../../api/client';
import type { ReactNode } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useContainerWidth } from '../../hooks/useContainerWidth';
import { useIsMobile } from '../../hooks/useIsMobile';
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

/** The title and the edges of a card take as much room as this many services under each other. */
const CARD_ROWS = 2.7;

/** Services stand two beside each other, and a long name takes a second line. */
function rowsOf(services: Service[]) {
  let rows = 0;
  for (let at = 0; at < services.length; at += 2) rows += services.slice(at, at + 2).some(({ name }) => name.length > 14) ? 1.8 : 1;
  return rows;
}

/** Puts the longest cards first, each in the column that is shortest so far, so the page stays low. */
function balance<T extends { rows: number }>(cards: T[], count: number, taken: number) {
  const columns = Array.from({ length: count }, (_, place) => ({ rows: place ? 0 : taken, cards: [] as T[] }));
  for (const card of count > 1 ? [...cards].sort((a, b) => b.rows - a.rows) : cards) {
    const shortest = columns.reduce((best, column) => column.rows < best.rows ? column : best);
    shortest.cards.push(card);
    shortest.rows += card.rows + CARD_ROWS;
  }
  return columns.map((column) => column.cards);
}

/** Every service, in cards that fill the page before it has to scroll. `first` is another card before them, as high as `firstRows` services. */
export function GatusWidget({ first, firstRows }: { first: ReactNode; firstRows: number }) {
  const { ref, width } = useContainerWidth();
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const count = Math.max(1, Math.floor((width + rem) / (17.2 * rem)));
  const { data, error } = useQuery<GatusStatus>('/api/gatus/status', () => api.get('/api/gatus/status'), { refetchInterval: 60_000 });
  const { hasPermission } = useAuth();
  const narrow = useIsMobile();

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
        {first}
      </section>
    );
  }

  const troubled = data.services.filter((service) => service.status !== 'healthy')
    .sort((a, b) => a.status.localeCompare(b.status) || a.name.localeCompare(b.name));
  const groups = byGroup(data.services);
  const cards = groups.map(([group, services]) => ({ group, services, rows: rowsOf(services) }));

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
      <div ref={ref} className="lab-groups">
        {balance(cards, count, firstRows).map((column, place) => (
          <div key={place}>
            {place === 0 && first}
            {column.map(({ group, services }) => <GroupCard key={`${group}:${narrow}`} title={group || (groups.length > 1 ? 'Other' : 'Services')} services={services} folded={narrow} />)}
          </div>
        ))}
      </div>
    </section>
  );
}

/** A phone shows the groups, and the services of one when it is tapped. */
function GroupCard({ title, services, folded }: { title: string; services: Service[]; folded: boolean }) {
  const up = services.filter((service) => service.status === 'healthy').length;
  return (
    <details className="lab-card" open={!folded}>
      <summary onClick={folded ? undefined : (event) => event.preventDefault()} tabIndex={folded ? undefined : -1}><h3>{title}<small>{up === services.length ? `${up} up` : `${up} of ${services.length} up`}</small></h3></summary>
      <ul>
        {services.map((service) => (
          <li key={service.name} data-status={service.status}><i aria-hidden="true" />{service.name}<span className="sr-only">, {LABELS[service.status]}</span></li>
        ))}
      </ul>
    </details>
  );
}
