import { useQuery } from '../../lib/query';
import { api } from '../../api/client';
import { GITHUB_REPO, RELEASES } from '../../lib/appVersion';

const LINE = { 'aria-hidden': true, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

/** The repository and the build that is running. On a wall screen it is only text: GitHub has no way back to Horizon. */
export function VersionLink({ linked = true }: { linked?: boolean }) {
  const { data } = useQuery<{ version: string }>('/api/config', () => api.get('/api/config'));
  if (!data?.version) return null;
  const version = <>
    {data.version}
    <svg {...LINE} className="size-3.5 shrink-0"><path d="M20 13 13 20a2 2 0 0 1-2.8 0L3 12.8V4a1 1 0 0 1 1-1h8.8L20 10.2a2 2 0 0 1 0 2.8ZM7.5 7.5h.01" /></svg>
  </>;
  if (!linked) return <p className="horizon-build justify-end">{version}</p>;
  return (
    <div className="flex">
      <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer" aria-label="Horizon on GitHub" className="flex min-h-11 flex-1 items-center gap-3 px-4 py-2 text-sm text-ink hover:bg-panel-hover focus-visible:bg-panel-hover">
        <svg {...LINE} className="size-4 shrink-0 text-ink-muted"><path d="M15 22v-4a3.5 3.5 0 0 0-1-2.7c3.3-.4 6.7-1.6 6.7-7.3a5.7 5.7 0 0 0-1.5-4c.1-.4.7-1.8-.2-3.7 0 0-1.3-.4-4.2 1.5a14.6 14.6 0 0 0-7.6 0C4.3-.1 3 .3 3 .3 2.1 2.2 2.7 3.6 2.8 4a5.7 5.7 0 0 0-1.5 4c0 5.7 3.4 6.9 6.7 7.3A3.5 3.5 0 0 0 7 18v4m0-3c-3 .9-4-1.5-5-2" transform="translate(1 1) scale(.92)" /></svg>
        GitHub
      </a>
      <a href={RELEASES} target="_blank" rel="noopener noreferrer" title="Release notes" aria-label={`Version ${data.version}, release notes`} className="horizon-build">{version}</a>
    </div>
  );
}
