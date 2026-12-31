import { useQuery } from '../../lib/query';
import { api } from '../../api/client';
import { RELEASES } from '../../lib/appVersion';

/** On a wall screen it is only text: the releases page has no way back to Horizon. */
export function VersionLink({ className = '', linked = true }: { className?: string; linked?: boolean }) {
  const { data } = useQuery<{ version: string }>('/api/config', () => api.get('/api/config'));
  if (!data?.version) return null;
  if (!linked) return <p className={className}>Version {data.version}</p>;
  return <a href={RELEASES} target="_blank" rel="noopener noreferrer" className={className}>Version {data.version}</a>;
}
