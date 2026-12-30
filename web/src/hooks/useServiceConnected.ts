import { api } from '../api/client';
import { useQuery } from '../lib/query';

/** False only when the server says this service is not set up, so nothing disappears while that is unknown. */
export function useServiceConnected() {
  const { data } = useQuery<{ connected?: Record<string, boolean> }>('/api/config', () => api.get('/api/config'), { staleTime: 60_000 });
  return (service: string) => data?.connected?.[service] !== false;
}
