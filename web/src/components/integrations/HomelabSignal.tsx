import { Link } from 'react-router-dom';
import { api, type GatusStatus, type SeerrStatus } from '../../api/client';
import { useQuery } from '../../lib/query';

export function HomelabSignal() {
  const { data: services, error: serviceError } = useQuery<GatusStatus>(
    '/api/gatus/status', () => api.get('/api/gatus/status'), { refetchInterval: 60_000 },
  );
  const { data: media, error: mediaError } = useQuery<SeerrStatus>(
    '/api/seerr/requests', () => api.get('/api/seerr/requests'), { refetchInterval: 60_000 },
  );

  const failing = serviceError ? 0 : services?.failing ?? 0;
  const unstable = serviceError ? 0 : services?.unstable ?? 0;
  const pending = mediaError ? 0 : media?.pending ?? 0;
  const parts = [
    failing > 0 && `${failing} down`,
    unstable > 0 && `${unstable} unstable`,
    pending > 0 && `${pending} ${pending === 1 ? 'request' : 'requests'}`,
  ].filter(Boolean);
  if (!parts.length) return null;
  return (
    <Link to="/homelab" className="horizon-signal" data-level={failing ? 'failing' : unstable ? 'unstable' : 'requests'}>
      <i aria-hidden="true" /><span><span className="sr-only">Homelab: </span>{parts.join(' · ')}</span>
    </Link>
  );
}
