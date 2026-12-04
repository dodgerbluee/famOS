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

  const problems = serviceError ? 0 : (services?.failing ?? 0) + (services?.unstable ?? 0);
  const pending = mediaError ? 0 : media?.pending ?? 0;
  if (!problems && !pending) return null;
  return (
    <Link to="/homelab" className="horizon-homelab-status flex items-center gap-1.5 rounded-md text-xs text-ink-muted hover:text-brand-soft hover:underline">
      <svg aria-hidden="true" className="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.45">
        <rect x="3" y="4" width="18" height="7" rx="2" />
        <rect x="3" y="13" width="18" height="7" rx="2" />
        <circle cx="8" cy="7.5" r="1.7" stroke="none" fill={problems ? 'var(--color-warning)' : 'currentColor'} opacity={problems ? 1 : 0.35} />
        <circle cx="8" cy="16.5" r="1.7" stroke="none" fill={pending ? 'var(--color-highlight)' : 'currentColor'} opacity={pending ? 1 : 0.35} />
        <path d="M12 7.5h4m-4 9h4" />
      </svg>
      <div className="flex flex-wrap gap-x-2">
        {!!problems && <span>{problems} service {problems === 1 ? 'issue' : 'issues'}</span>}
        {!!pending && <span>{pending} pending media {pending === 1 ? 'request' : 'requests'}</span>}
      </div>
    </Link>
  );
}
