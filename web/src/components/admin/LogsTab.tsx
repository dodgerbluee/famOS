import { useState } from 'react';
import { api } from '../../api/client';
import { copyText } from '../../lib/copyText';
import { useQuery } from '../../lib/query';
import { formatDate, useTimezone } from '../../lib/timezone';
import { toast } from '../../lib/toast';
import { Section } from '../ui/SettingRow';
import { Select } from '../ui/Select';
import { LoadError, LoadingRows } from '../ui/States';

interface Line { time: string; level: string; message: string; detail?: string }

export function LogsTab() {
  const timezone = useTimezone();
  const [level, setLevel] = useState('');
  const [paused, setPaused] = useState(false);
  const path = `/api/admin/logs${level ? `?level=${level}` : ''}`;
  const { data: lines, error, refetch } = useQuery<Line[]>(path, () => api.get(path), { refetchInterval: paused ? 0 : 2000 });
  const copy = async () => {
    const text = (lines ?? []).map((line) => [line.time, line.level, line.message, line.detail].filter(Boolean).join(' ')).join('\n');
    if (await copyText(text)) toast('Copied', 'success');
    else toast('This browser does not allow copying.', 'info');
  };
  return (
    <Section
      title="Logs"
      intro="Sign-ins, changes, refused requests and problems since the server started, newest first. Keys and passwords are left out."
      action={<div className="flex flex-wrap gap-2">
        <Select aria-label="Show" value={level} onValueChange={setLevel} className="hz-input w-48">
          <option value="">Everything</option>
          <option value="warn">Warnings</option>
          <option value="error">Errors</option>
        </Select>
        <button type="button" className="hz-button" onClick={() => { if (paused) refetch(); setPaused(!paused); }}>{paused ? 'Resume' : 'Pause'}</button>
        <button type="button" className="hz-button" disabled={!lines?.length} onClick={() => void copy()}>Copy</button>
      </div>}
    >
      {error && <LoadError what="the logs" onRetry={refetch} shown={Boolean(lines)} />}
      {!lines && !error && <LoadingRows label="Loading the logs" />}
      {lines?.length === 0 && <p className="py-3 text-ink-muted">No {{ warn: 'warnings', error: 'errors' }[level] ?? 'messages'} since the server started.</p>}
      <ol className="hz-rows">
        {lines?.map((line, i) => (
          <li key={`${line.time}-${i}`} className="py-2 [overflow-wrap:anywhere]">
            <p className="text-sm text-ink-muted">
              {formatDate(new Date(line.time), timezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })}
              {line.level.toLowerCase() !== 'info' && <b className={`ms-2 ${line.level.toLowerCase() === 'error' ? 'text-negative' : 'text-warning'}`}>{{ warn: 'Warning', error: 'Error' }[line.level.toLowerCase()] ?? line.level}</b>}
            </p>
            <p>{line.message}{line.detail && <span className="text-ink-muted"> {line.detail}</span>}</p>
          </li>
        ))}
      </ol>
    </Section>
  );
}
