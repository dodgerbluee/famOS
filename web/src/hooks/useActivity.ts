import { api, type ActivityDay } from '../api/client';
import { useQuery } from '../lib/query';

export function useActivity(kind: ActivityDay['kind']) {
  const path = `/api/activity?days=84&kind=${kind}`;
  return useQuery<ActivityDay[]>(path, () => api.get(path), { staleTime: 30_000, refetchInterval: 120_000 });
}
