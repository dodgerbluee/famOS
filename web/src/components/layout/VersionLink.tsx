import { useQuery } from '../../lib/query';
import { api } from '../../api/client';
import { GITHUB_REPO, RELEASES } from '../../lib/appVersion';

/** The build that is running. On a wall screen it is only text: GitHub has no way back to Horizon. */
export function VersionLink({ linked = true }: { linked?: boolean }) {
  const { data } = useQuery<{ version: string }>('/api/config', () => api.get('/api/config'));
  if (!data?.version) return null;
  if (!linked) return <p className="flex min-h-11 items-center px-4 text-sm text-ink-muted">Version {data.version}</p>;
  return (
    <div className="horizon-version">
      <a href={RELEASES} target="_blank" rel="noopener noreferrer" title="Release notes" className="horizon-build-link">
        <img src="/favicon.svg" width="24" height="24" alt="" />
        <b>Horizon</b>
        <span>Version {data.version}</span>
      </a>
      <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer" title="Horizon on GitHub" aria-label="Horizon on GitHub" className="horizon-repo-link">
        <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 22v-4a3.5 3.5 0 0 0-1-2.7c3.3-.4 6.7-1.6 6.7-7.3a5.7 5.7 0 0 0-1.5-4c.1-.4.7-1.8-.2-3.7 0 0-1.3-.4-4.2 1.5a14.6 14.6 0 0 0-7.6 0C4.3-.1 3 .3 3 .3 2.1 2.2 2.7 3.6 2.8 4a5.7 5.7 0 0 0-1.5 4c0 5.7 3.4 6.9 6.7 7.3A3.5 3.5 0 0 0 7 18v4m0-3c-3 .9-4-1.5-5-2" transform="translate(1 1) scale(.92)" />
        </svg>
      </a>
    </div>
  );
}
