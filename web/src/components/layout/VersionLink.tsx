import { useQuery } from '../../lib/query';
import { api } from '../../api/client';
import { RELEASES } from '../../lib/appVersion';

export function VersionLink({ className = '' }: { className?: string }) {
  const { data } = useQuery<{ version: string }>('/api/config', () => api.get('/api/config'));
  if (!data?.version) return null;
  return <a href={RELEASES} target="_blank" rel="noopener noreferrer" className={className}>Version {data.version}</a>;
}
