import { useState, type ReactNode } from 'react';
import { api } from '../../../api/client';
import { invalidateQueriesWithPrefix, useQuery } from '../../../lib/query';
import { toastError } from '../../../lib/toast';
import { SettingRow, Badge, type Status } from '../../ui/SettingRow';
import { LoadError, LoadingRows } from '../../ui/States';
import { TestMessage, type TestResult } from './SettingsDialog';

/** Accounts of a service that can be connected more than once. */
export function SourceList<T extends { id: string; name: string }>({ path, what, empty, status, about, test, actions, form }: {
  path: string;
  /** In the plural, for messages: "albums". */
  what: string;
  empty: string;
  status: (source: T) => Status;
  about: (source: T) => ReactNode;
  test: (source: T) => Promise<TestResult>;
  /** Buttons besides Test and Edit. */
  actions?: (source: T, change: (body: object) => void) => ReactNode;
  form: (source: T | null, onClose: () => void) => ReactNode;
}) {
  const { data, error, refetch } = useQuery<T[]>(path, () => api.get(path));
  const [open, setOpen] = useState<T | 'new' | null>(null);
  const [testing, setTesting] = useState('');
  const [results, setResults] = useState<Record<string, TestResult>>({});

  const refresh = () => invalidateQueriesWithPrefix(path);
  const run = async (source: T) => {
    setTesting(source.id);
    const result = await test(source).catch((err: unknown) => ({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' }));
    setResults((current) => ({ ...current, [source.id]: result }));
    setTesting('');
  };
  const change = (source: T) => (body: object) => {
    api.put(`${path}/${source.id}`, body).catch((err) => toastError(err, 'Could not save this change.')).finally(refresh);
  };

  return (
    <>
      {error && <LoadError what={what} onRetry={refetch} shown={Boolean(data)} />}
      {!data && !error && <LoadingRows label={`Loading ${what}`} />}
      {data?.length === 0 && <p className="py-3 text-ink-muted">{empty}</p>}
      <div className="hz-rows">
        {data?.map((source) => {
          const result = results[source.id];
          return (
            <SettingRow key={source.id} title={source.name} badge={<Badge status={result && !result.ok ? 'error' : status(source)} />} about={<>{about(source)}<TestMessage result={result ?? null} /></>}>
              {actions?.(source, change(source))}
              <button type="button" className="hz-button" aria-label={`Test ${source.name}`} disabled={testing === source.id} onClick={() => void run(source)}>{testing === source.id ? 'Testing…' : 'Test'}</button>
              <button type="button" className="hz-button" aria-label={`Edit ${source.name}`} onClick={() => setOpen(source)}>Edit</button>
            </SettingRow>
          );
        })}
      </div>
      <button type="button" className="hz-button mt-2" onClick={() => setOpen('new')}>Add {{ albums: 'album', 'music servers': 'server', 'AI providers': 'provider' }[what] ?? 'one'}</button>
      {open && form(open === 'new' ? null : open, () => { setOpen(null); refresh(); })}
    </>
  );
}
